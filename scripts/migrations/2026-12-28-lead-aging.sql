-- Lead aging: New Homeowner -> Enfin Pin (90-180 days) -> Aged Lead (181+).
--
-- Rules (agreed with the owner 2026-12-28):
--   * Only leads whose CURRENT status is New Homeowner move (notes, door
--     knocks and earlier status changes don't matter).
--   * Age counts from the day the lead was added to the app (created_at:
--     upload day, or the day a rep entered it by hand). Special list
--     (e.g. Tempo CSC) leads instead count from the day they were set to
--     New Homeowner (aging_started_at), and stay on their list.
--   * 90-180 days -> Enfin Pin. 181+ days -> Aged Lead. A system Enfin Pin
--     still on Enfin Pin at 181 days -> Aged Lead.
--   * Once the system has switched a lead, any other change to its status
--     (a rep, an admin, an appointment) locks it: the system never touches
--     it again, even if it's set back to New Homeowner.
--   * Each switch is a lead_history row with source 'system' and no user,
--     so it never counts as a door knock (door_knock_events only reads
--     source = 'user').
-- Days are counted on Pacific dates, like door knocks.

-- 1. Which dispositions the aging rule uses, and which only the system sets.
alter table public.dispositions
  add column if not exists aging_role text,
  add column if not exists system_only boolean not null default false;

alter table public.dispositions drop constraint if exists dispositions_aging_role_check;
alter table public.dispositions add constraint dispositions_aging_role_check
  check (aging_role in ('new_homeowner', 'enfin_pin', 'aged_lead'));
create unique index if not exists dispositions_aging_role_key on public.dispositions (aging_role);
-- The job sets these on regular leads, which special-only statuses can't be on.
alter table public.dispositions drop constraint if exists dispositions_aging_not_special_only;
alter table public.dispositions add constraint dispositions_aging_not_special_only
  check (aging_role is null or not special_only);

update public.dispositions set aging_role = 'new_homeowner' where name = 'New Homeowner';
do $$ begin
  if not exists (select 1 from public.dispositions where aging_role = 'new_homeowner') then
    raise exception 'New Homeowner disposition not found';
  end if;
end $$;

-- New statuses go right after New Homeowner in the list.
update public.dispositions set sort_order = sort_order + 2
  where sort_order > (select sort_order from public.dispositions where aging_role = 'new_homeowner');
insert into public.dispositions (name, color, sort_order, aging_role, system_only)
select v.name, v.color, nh.sort_order + v.off, v.role, true
from (values ('Enfin Pin', '#14B8A6', 1, 'enfin_pin'), ('Aged Lead', '#9CA3AF', 2, 'aged_lead')) v(name, color, off, role)
cross join (select sort_order from public.dispositions where aging_role = 'new_homeowner') nh
on conflict (name) do update set aging_role = excluded.aging_role, system_only = true;

-- 2. Per-lead aging state.
--   aging_started_at: clock start for special list leads (null = not on
--     the clock). Regular leads use created_at.
--   aging_state: null = never switched by the system; 'enfin' / 'aged' =
--     the system set the current status; 'locked' = switched, then
--     changed by someone else, so it's left alone for good.
alter table public.leads
  add column if not exists aging_started_at timestamptz,
  add column if not exists aging_state text;
alter table public.leads drop constraint if exists leads_aging_state_check;
alter table public.leads add constraint leads_aging_state_check
  check (aging_state in ('enfin', 'aged', 'locked'));

-- Special list leads already on New Homeowner start their clock now (none today).
update public.leads set aging_started_at = now()
where special_list_id is not null and aging_started_at is null
  and disposition_id = (select id from public.dispositions where aging_role = 'new_homeowner');

-- 3. Keep aging state in step with status changes made by anyone but the job.
create or replace function public.leads_aging_on_status_change()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  nh_id uuid;
begin
  if current_setting('app.lead_aging', true) = 'on' then
    return new;
  end if;
  if tg_op = 'UPDATE' and new.disposition_id is not distinct from old.disposition_id
     and new.special_list_id is not distinct from old.special_list_id then
    return new;
  end if;

  -- Enfin Pin / Aged Lead can only be set by the job.
  if new.disposition_id is not null
     and (tg_op = 'INSERT' or new.disposition_id is distinct from old.disposition_id)
     and exists (select 1 from dispositions where id = new.disposition_id and system_only) then
    raise exception 'That status is set automatically and can''t be picked';
  end if;

  if tg_op = 'UPDATE' and new.disposition_id is distinct from old.disposition_id
     and old.aging_state in ('enfin', 'aged') then
    new.aging_state := 'locked';
  end if;

  -- Special list leads: the clock starts when they become New Homeowner.
  select id into nh_id from dispositions where aging_role = 'new_homeowner';
  if new.special_list_id is not null and new.disposition_id = nh_id
     and (tg_op = 'INSERT' or old.disposition_id is distinct from nh_id or old.special_list_id is null) then
    new.aging_started_at := now();
  end if;
  return new;
end;
$$;

drop trigger if exists trg_leads_aging on public.leads;
create trigger trg_leads_aging before insert or update of disposition_id, special_list_id on public.leads
  for each row execute function public.leads_aging_on_status_change();

-- 4. The job. Returns how many leads moved to each status.
create or replace function public.run_lead_aging(dry_run boolean default false)
returns table(to_enfin_pin integer, to_aged_lead integer)
language plpgsql
security definer
set search_path = public
as $$
declare
  nh dispositions%rowtype;
  enfin dispositions%rowtype;
  aged dispositions%rowtype;
  today date := (now() at time zone 'America/Los_Angeles')::date;
  n_enfin integer := 0;
  n_aged integer := 0;
begin
  select * into nh from dispositions where aging_role = 'new_homeowner';
  select * into enfin from dispositions where aging_role = 'enfin_pin';
  select * into aged from dispositions where aging_role = 'aged_lead';
  if nh.id is null or enfin.id is null or aged.id is null then
    raise exception 'Lead aging statuses are missing';
  end if;

  create temp table _aging on commit drop as
  select l.id, l.disposition_id as old_id,
    case
      when today - (coalesce(case when l.special_list_id is null then l.created_at end, l.aging_started_at)
                    at time zone 'America/Los_Angeles')::date >= 181 then aged.id
      else enfin.id
    end as new_id
  from leads l
  where l.deleted_at is null
    and l.archived_at is null
    and (l.special_list_id is null or l.aging_started_at is not null)
    and today - (coalesce(case when l.special_list_id is null then l.created_at end, l.aging_started_at)
                 at time zone 'America/Los_Angeles')::date >= 90
    and (
      (l.disposition_id = nh.id and l.aging_state is null)
      or (l.disposition_id = enfin.id and l.aging_state = 'enfin')
    );
  -- An Enfin Pin under 181 days stays put.
  delete from _aging where old_id = enfin.id and new_id = enfin.id;

  select count(*) filter (where new_id = enfin.id), count(*) filter (where new_id = aged.id)
    into n_enfin, n_aged from _aging;

  if not dry_run then
    perform set_config('app.lead_aging', 'on', true);
    update leads l
      set disposition_id = a.new_id,
          aging_state = case when a.new_id = aged.id then 'aged' else 'enfin' end,
          updated_at = now()
      from _aging a where a.id = l.id;
    insert into lead_history (lead_id, user_id, field_changed, old_value, new_value, source)
      select a.id, null, 'disposition',
        case when a.old_id = nh.id then nh.name else enfin.name end,
        case when a.new_id = aged.id then aged.name else enfin.name end,
        'system'
      from _aging a;
    perform set_config('app.lead_aging', 'off', true);
  end if;

  drop table _aging;
  return query select n_enfin, n_aged;
end;
$$;

revoke all on function public.run_lead_aging(boolean) from public, anon, authenticated;
grant execute on function public.run_lead_aging(boolean) to service_role;
