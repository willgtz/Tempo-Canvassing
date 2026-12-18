-- Site surveys, part 2: tables, rules, and the tech lockdown.
--
-- All writes to these tables go through server actions using the service
-- role, after the action checks who's asking (closer of the appointment,
-- admin, or the tech) and the booking rules (open slots, no same-day,
-- signed HIC). RLS here is read-only visibility: admins and the tech see
-- everything, a closer sees surveys on appointments they close.

create extension if not exists btree_gist;

-- ── helpers ────────────────────────────────────────────────────────────
create or replace function public.is_site_survey_tech(uid uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from profiles where id = uid and role = 'site_survey_tech' and active = true);
$$;

create or replace function public.can_manage_site_surveys(uid uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select public.is_admin(uid) or public.is_site_survey_tech(uid);
$$;

create or replace function public.is_closer_on_appointment(appt_id uuid, uid uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from appointment_assignments
    where appointment_id = appt_id and user_id = uid and role = 'closer'
  );
$$;

-- Lowercase, punctuation stripped, street words abbreviated (Street→st,
-- Drive→dr…), unit words collapsed to "unit", plus the 5-digit ZIP.
create or replace function public.normalize_address(line text, zip text)
returns text language plpgsql immutable as $$
declare
  w text;
  result text := '';
  z text;
begin
  if line is null or btrim(line) = '' then return null; end if;
  line := lower(line);
  line := regexp_replace(line, '#\s*', ' unit ', 'g');
  line := regexp_replace(line, '[^a-z0-9 ]', ' ', 'g');
  line := btrim(regexp_replace(line, '\s+', ' ', 'g'));
  foreach w in array regexp_split_to_array(line, ' ') loop
    w := case w
      when 'street' then 'st' when 'str' then 'st'
      when 'drive' then 'dr' when 'avenue' then 'ave' when 'av' then 'ave'
      when 'road' then 'rd' when 'boulevard' then 'blvd' when 'lane' then 'ln'
      when 'court' then 'ct' when 'circle' then 'cir' when 'place' then 'pl'
      when 'parkway' then 'pkwy' when 'highway' then 'hwy' when 'terrace' then 'ter'
      when 'trail' then 'trl' when 'square' then 'sq'
      when 'north' then 'n' when 'south' then 's' when 'east' then 'e' when 'west' then 'w'
      when 'northeast' then 'ne' when 'northwest' then 'nw'
      when 'southeast' then 'se' when 'southwest' then 'sw'
      when 'apartment' then 'unit' when 'apt' then 'unit' when 'suite' then 'unit'
      when 'ste' then 'unit' when 'no' then 'unit'
      else w end;
    result := result || ' ' || w;
  end loop;
  result := btrim(regexp_replace(result, '(unit )+', 'unit ', 'g'));
  z := left(regexp_replace(coalesce(zip, ''), '[^0-9]', '', 'g'), 5);
  if z <> '' then result := result || ' ' || z; end if;
  return result;
end;
$$;

-- Street only (no unit, no ZIP) — for "possible match" suggestions.
create or replace function public.address_street_key(line text)
returns text language sql immutable as $$
  select nullif(btrim(regexp_replace(coalesce(public.normalize_address(line, null), ''), ' unit .*$', '')), '');
$$;

-- ── settings (one row) ─────────────────────────────────────────────────
create table if not exists public.site_survey_settings (
  id boolean primary key default true check (id),
  availability_mode text not null default 'weekly'
    check (availability_mode in ('weekly', 'open_slots', 'template')),
  slot_minutes int not null default 60 check (slot_minutes between 15 and 240),
  arrival_window_minutes int not null default 120 check (arrival_window_minutes between 15 and 480),
  booking_horizon_days int not null default 30 check (booking_horizon_days between 1 and 365),
  -- Earliest bookable day for reps and admins, in days from today. Never 0.
  min_lead_days int not null default 1 check (min_lead_days between 1 and 30),
  -- {"scheduled": {"customer": true, "rep": true, "tech": true}, ...}; a
  -- missing key means on.
  email_toggles jsonb not null default '{}'::jsonb,
  -- Preview deployments send every email here instead of to the real
  -- recipient (nothing is sent from a preview when this is empty).
  preview_test_email text,
  updated_by uuid references public.profiles(id),
  updated_at timestamptz not null default now()
);
insert into public.site_survey_settings (id) values (true) on conflict do nothing;

-- ── surveys ────────────────────────────────────────────────────────────
create table if not exists public.site_surveys (
  id uuid primary key default gen_random_uuid(),
  appointment_id uuid references public.appointments(id) on delete set null,
  technician_id uuid not null references public.profiles(id),
  scheduled_start timestamptz not null,
  scheduled_end timestamptz not null,
  arrival_window_start timestamptz not null,
  arrival_window_end timestamptz not null,
  status text not null default 'scheduled' check (status in (
    'scheduled', 'rescheduled', 'completed', 'not_home', 'unable_to_reach', 'need_access', 'canceled'
  )),
  need_access_reason text check (need_access_reason in ('gate_hoa', 'locked_panel', 'pets', 'attic_access', 'other')),
  -- Snapshot at booking (from the signed HIC, else the lead), and the only
  -- customer details an unlinked survey has.
  customer_name text,
  customer_phone text,
  customer_email text,
  address_line text,
  city text,
  state text,
  zip text,
  normalized_address text,
  created_by uuid not null references public.profiles(id),
  created_via text not null check (created_via in ('rep', 'admin', 'tech')),
  -- The tech booked a time outside availability or over another survey.
  tech_override boolean not null default false,
  -- Booked outside availability on purpose (tech, or admin override), so
  -- it isn't flagged as a conflict later.
  booked_outside_availability boolean not null default false,
  idempotency_key uuid unique,
  -- Why an admin should look at it: appointment_deleted,
  -- appointment_canceled, suggested_link.
  needs_review text,
  suggested_appointment_id uuid references public.appointments(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (scheduled_end > scheduled_start),
  check (arrival_window_end > arrival_window_start)
);

-- No double booking per tech, except the tech's own deliberate overrides.
alter table public.site_surveys drop constraint if exists site_surveys_no_overlap;
alter table public.site_surveys add constraint site_surveys_no_overlap exclude using gist (
  technician_id with =,
  tstzrange(scheduled_start, scheduled_end) with &&
) where (not tech_override and status in ('scheduled', 'rescheduled'));

-- One live survey per appointment.
create unique index if not exists site_surveys_one_per_appointment
  on public.site_surveys (appointment_id) where appointment_id is not null and status <> 'canceled';
create index if not exists site_surveys_start_idx on public.site_surveys (scheduled_start);
create index if not exists site_surveys_appointment_idx on public.site_surveys (appointment_id);

create or replace function public.site_surveys_before_write()
returns trigger language plpgsql as $$
begin
  new.normalized_address := public.normalize_address(new.address_line, new.zip);
  new.updated_at := now();
  return new;
end;
$$;
drop trigger if exists site_surveys_before_write on public.site_surveys;
create trigger site_surveys_before_write before insert or update on public.site_surveys
  for each row execute function public.site_surveys_before_write();

create table if not exists public.site_survey_notes (
  id uuid primary key default gen_random_uuid(),
  survey_id uuid not null references public.site_surveys(id) on delete cascade,
  author_id uuid not null references public.profiles(id),
  body text not null default '',
  -- Storage paths in the site-survey-photos bucket.
  attachments jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists site_survey_notes_survey_idx on public.site_survey_notes (survey_id);

create table if not exists public.site_survey_events (
  id uuid primary key default gen_random_uuid(),
  survey_id uuid not null references public.site_surveys(id) on delete cascade,
  actor_id uuid references public.profiles(id),
  event_type text not null,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists site_survey_events_survey_idx on public.site_survey_events (survey_id);

create table if not exists public.site_survey_email_log (
  id uuid primary key default gen_random_uuid(),
  survey_id uuid not null references public.site_surveys(id) on delete cascade,
  event text not null,
  recipient_type text not null check (recipient_type in ('customer', 'rep', 'tech')),
  recipient_email text,
  status text not null check (status in ('sent', 'failed', 'skipped')),
  reason text,
  sent_by uuid references public.profiles(id),
  created_at timestamptz not null default now()
);
create index if not exists site_survey_email_log_survey_idx on public.site_survey_email_log (survey_id);

-- ── availability ───────────────────────────────────────────────────────
-- Mode 1: weekly hours (several ranges per day allowed) …
create table if not exists public.technician_availability_rules (
  id uuid primary key default gen_random_uuid(),
  technician_id uuid not null references public.profiles(id) on delete cascade,
  weekday smallint not null check (weekday between 0 and 6), -- 0 = Sunday
  start_time time not null,
  end_time time not null,
  check (end_time > start_time)
);
create index if not exists technician_availability_rules_tech_idx on public.technician_availability_rules (technician_id);

-- … minus blocked time. No times = all day. repeat_weekly repeats on the
-- start date's weekday until end_date (or forever when end_date is null).
create table if not exists public.technician_availability_blocks (
  id uuid primary key default gen_random_uuid(),
  technician_id uuid not null references public.profiles(id) on delete cascade,
  start_date date not null,
  end_date date,
  start_time time,
  end_time time,
  repeat_weekly boolean not null default false,
  reason text,
  created_by uuid references public.profiles(id),
  created_at timestamptz not null default now(),
  check ((start_time is null) = (end_time is null)),
  check (start_time is null or end_time > start_time),
  check (end_date is null or end_date >= start_date),
  check (repeat_weekly or end_date is not null)
);
create index if not exists technician_availability_blocks_tech_idx on public.technician_availability_blocks (technician_id);

-- Mode 2: specific open slots.
create table if not exists public.technician_open_slots (
  id uuid primary key default gen_random_uuid(),
  technician_id uuid not null references public.profiles(id) on delete cascade,
  starts_at timestamptz not null,
  created_at timestamptz not null default now(),
  unique (technician_id, starts_at)
);

-- Mode 3: standard slot times per weekday, with per-date on/off.
create table if not exists public.technician_slot_templates (
  id uuid primary key default gen_random_uuid(),
  technician_id uuid not null references public.profiles(id) on delete cascade,
  weekday smallint not null check (weekday between 0 and 6),
  start_time time not null,
  unique (technician_id, weekday, start_time)
);

-- start_time null = the whole day.
create table if not exists public.technician_slot_overrides (
  id uuid primary key default gen_random_uuid(),
  technician_id uuid not null references public.profiles(id) on delete cascade,
  date date not null,
  start_time time,
  is_open boolean not null,
  unique nulls not distinct (technician_id, date, start_time)
);

-- ── RLS (read-only; writes go through server actions) ──────────────────
alter table public.site_survey_settings enable row level security;
alter table public.site_surveys enable row level security;
alter table public.site_survey_notes enable row level security;
alter table public.site_survey_events enable row level security;
alter table public.site_survey_email_log enable row level security;
alter table public.technician_availability_rules enable row level security;
alter table public.technician_availability_blocks enable row level security;
alter table public.technician_open_slots enable row level security;
alter table public.technician_slot_templates enable row level security;
alter table public.technician_slot_overrides enable row level security;

drop policy if exists site_survey_settings_select on public.site_survey_settings;
create policy site_survey_settings_select on public.site_survey_settings for select to authenticated
  using (public.can_manage_site_surveys(auth.uid()));

drop policy if exists site_surveys_select on public.site_surveys;
create policy site_surveys_select on public.site_surveys for select to authenticated using (
  public.can_manage_site_surveys(auth.uid())
  or (appointment_id is not null and public.is_closer_on_appointment(appointment_id, auth.uid()))
);

drop policy if exists site_survey_notes_select on public.site_survey_notes;
create policy site_survey_notes_select on public.site_survey_notes for select to authenticated
  using (exists (select 1 from public.site_surveys s where s.id = survey_id));

drop policy if exists site_survey_events_select on public.site_survey_events;
create policy site_survey_events_select on public.site_survey_events for select to authenticated
  using (exists (select 1 from public.site_surveys s where s.id = survey_id));

drop policy if exists site_survey_email_log_select on public.site_survey_email_log;
create policy site_survey_email_log_select on public.site_survey_email_log for select to authenticated
  using (exists (select 1 from public.site_surveys s where s.id = survey_id));

drop policy if exists technician_availability_rules_select on public.technician_availability_rules;
create policy technician_availability_rules_select on public.technician_availability_rules for select to authenticated
  using (public.can_manage_site_surveys(auth.uid()));
drop policy if exists technician_availability_blocks_select on public.technician_availability_blocks;
create policy technician_availability_blocks_select on public.technician_availability_blocks for select to authenticated
  using (public.can_manage_site_surveys(auth.uid()));
drop policy if exists technician_open_slots_select on public.technician_open_slots;
create policy technician_open_slots_select on public.technician_open_slots for select to authenticated
  using (public.can_manage_site_surveys(auth.uid()));
drop policy if exists technician_slot_templates_select on public.technician_slot_templates;
create policy technician_slot_templates_select on public.technician_slot_templates for select to authenticated
  using (public.can_manage_site_surveys(auth.uid()));
drop policy if exists technician_slot_overrides_select on public.technician_slot_overrides;
create policy technician_slot_overrides_select on public.technician_slot_overrides for select to authenticated
  using (public.can_manage_site_surveys(auth.uid()));

-- ── address matching ───────────────────────────────────────────────────
-- Appointments whose lead address or signed-HIC install address matches.
-- exact = same street, unit and ZIP; possible = same street.
create or replace function public.site_survey_address_matches(p_line text, p_zip text)
returns table (
  appointment_id uuid,
  match_type text,
  customer_name text,
  address text,
  scheduled_at timestamptz,
  closer_name text
)
language plpgsql stable security definer set search_path = public as $$
declare
  fk text := public.normalize_address(p_line, p_zip);
  sk text := public.address_street_key(p_line);
begin
  if not public.can_manage_site_surveys(auth.uid()) then
    raise exception 'not allowed';
  end if;
  if sk is null then return; end if;
  return query
  with cand as (
    select a.id as appt_id, a.scheduled_at as appt_at,
      coalesce(nullif(btrim(concat_ws(' ', l.first_name, l.last_name)), ''), 'Unknown') as cname,
      concat_ws(', ', l.address_line, l.city, l.state, l.zipcode) as addr,
      public.normalize_address(l.address_line, l.zipcode) as full_key,
      public.address_street_key(l.address_line) as street_key
    from appointments a join leads l on l.id = a.lead_id
    union all
    select h.appointment_id, a.scheduled_at, h.customer_name,
      concat_ws(', ', h.install_address_line, h.install_city, h.install_state, h.install_zip),
      public.normalize_address(h.install_address_line, h.install_zip),
      public.address_street_key(h.install_address_line)
    from hics h join appointments a on a.id = h.appointment_id
    where h.install_address_line is not null
  ),
  hits as (
    select distinct on (c.appt_id) c.appt_id, (c.full_key = fk) as is_exact, c.cname, c.addr, c.appt_at
    from cand c
    where c.full_key = fk or c.street_key = sk
    order by c.appt_id, (c.full_key = fk) desc
  )
  select h.appt_id,
    case when h.is_exact then 'exact' else 'possible' end,
    h.cname, h.addr, h.appt_at,
    (select p.full_name from appointment_assignments aa join profiles p on p.id = aa.user_id
      where aa.appointment_id = h.appt_id and aa.role = 'closer' limit 1)
  from hits h
  order by h.is_exact desc, h.appt_at desc
  limit 20;
end;
$$;

-- ── appointment lifecycle ──────────────────────────────────────────────
-- Deleted appointment: keep the survey, flag it (the FK then clears the link).
create or replace function public.site_surveys_on_appointment_delete()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  update site_surveys set needs_review = 'appointment_deleted'
  where appointment_id = old.id and status <> 'canceled';
  insert into site_survey_events (survey_id, actor_id, event_type, details)
  select id, auth.uid(), 'appointment_deleted', jsonb_build_object('appointment_id', old.id)
  from site_surveys where appointment_id = old.id and status <> 'canceled';
  return old;
end;
$$;
drop trigger if exists site_surveys_on_appointment_delete on public.appointments;
create trigger site_surveys_on_appointment_delete before delete on public.appointments
  for each row execute function public.site_surveys_on_appointment_delete();

-- Appointment set to Cancelled: flag its live survey for an admin.
create or replace function public.site_surveys_on_appointment_status()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.status_id is distinct from old.status_id
     and exists (select 1 from appointment_statuses where id = new.status_id and lower(name) in ('cancelled', 'canceled')) then
    update site_surveys set needs_review = 'appointment_canceled'
    where appointment_id = new.id and status in ('scheduled', 'rescheduled', 'not_home', 'unable_to_reach', 'need_access');
  end if;
  return new;
end;
$$;
drop trigger if exists site_surveys_on_appointment_status on public.appointments;
create trigger site_surveys_on_appointment_status after update of status_id on public.appointments
  for each row execute function public.site_surveys_on_appointment_status();

-- New appointment at an unlinked survey's address: suggest the link (an
-- admin confirms; never linked silently).
create or replace function public.site_surveys_suggest_link()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  key text;
begin
  select public.normalize_address(l.address_line, l.zipcode) into key from leads l where l.id = new.lead_id;
  if key is null then return new; end if;
  update site_surveys set suggested_appointment_id = new.id, needs_review = 'suggested_link'
  where appointment_id is null and status <> 'canceled' and normalized_address = key
    and suggested_appointment_id is null;
  return new;
end;
$$;
drop trigger if exists site_surveys_suggest_link on public.appointments;
create trigger site_surveys_suggest_link after insert on public.appointments
  for each row execute function public.site_surveys_suggest_link();

-- ── tech lockdown ──────────────────────────────────────────────────────
-- The tech already can't read leads, appointments or HICs (those policies
-- need admin, a zip, or an assignment). These close the few tables any
-- signed-in user can add rows to.
do $$
declare t text;
begin
  foreach t in array array['leads', 'lead_notes', 'lead_history', 'appointments', 'appointment_history', 'hics'] loop
    execute format('drop policy if exists %I on public.%I', t || '_no_site_survey_tech', t);
    execute format(
      'create policy %I on public.%I as restrictive for insert to authenticated with check (not public.is_site_survey_tech(auth.uid()))',
      t || '_no_site_survey_tech', t
    );
  end loop;
end $$;

-- ── realtime + storage ─────────────────────────────────────────────────
do $$
begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'site_surveys') then
    alter publication supabase_realtime add table public.site_surveys;
  end if;
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'site_survey_notes') then
    alter publication supabase_realtime add table public.site_survey_notes;
  end if;
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'site_survey_email_log') then
    alter publication supabase_realtime add table public.site_survey_email_log;
  end if;
end $$;

insert into storage.buckets (id, name, public) values ('site-survey-photos', 'site-survey-photos', false)
on conflict (id) do nothing;

-- Sample weekly hours (Mon–Fri 8–4) for any tech without hours yet. The
-- Reps page does the same when someone is made a tech.
insert into public.technician_availability_rules (technician_id, weekday, start_time, end_time)
select p.id, d, '08:00', '16:00'
from public.profiles p cross join generate_series(1, 5) d
where p.role = 'site_survey_tech'
  and not exists (select 1 from public.technician_availability_rules r where r.technician_id = p.id);
