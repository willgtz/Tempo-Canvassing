-- Company dashboard access for team leads: admins pick, per team lead,
-- which admin-dashboard sections they can see (read-only) on a
-- "Company" tab. Off by default. Replaces the old "Can view company-wide
-- door-knock leaderboard" switch (profiles.can_view_company_leaderboard).

create table if not exists public.company_dashboard_access (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  sections text[] not null default '{}',
  updated_by uuid references public.profiles(id) on delete set null,
  updated_at timestamptz not null default now()
);

alter table public.company_dashboard_access enable row level security;

drop policy if exists company_dashboard_access_select on public.company_dashboard_access;
create policy company_dashboard_access_select on public.company_dashboard_access
  for select using (user_id = auth.uid() or is_admin(auth.uid()));

drop policy if exists company_dashboard_access_admin_write on public.company_dashboard_access;
create policy company_dashboard_access_admin_write on public.company_dashboard_access
  for all using (is_admin(auth.uid())) with check (is_admin(auth.uid()));

-- Sections a viewer currently holds: only active team leads count.
create or replace function public.company_dashboard_sections(uid uuid)
returns text[]
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (select a.sections
     from company_dashboard_access a
     join profiles p on p.id = a.user_id
     where a.user_id = uid and p.role = 'team_lead' and p.active),
    '{}'::text[]
  );
$$;

-- Access belongs to the team lead role: changing someone away from team
-- lead removes it.
create or replace function public.clear_company_dashboard_access_on_role_change()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if old.role = 'team_lead' and new.role is distinct from 'team_lead' then
    delete from company_dashboard_access where user_id = new.id;
  end if;
  return new;
end;
$$;

drop trigger if exists clear_company_dashboard_access_on_role_change on public.profiles;
create trigger clear_company_dashboard_access_on_role_change
  after update of role on public.profiles
  for each row execute function public.clear_company_dashboard_access_on_role_change();

-- Door-knock counts: any door-knock section opens company-wide counts
-- (minus reps excluded from other people's view). Replaces the old
-- can_view_company_leaderboard clause.
create or replace function public.can_view_door_knock_count(viewer_id uuid, target_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select
    viewer_id = target_id
    or is_admin(viewer_id)
    or exists (
      select 1 from door_knock_visibility_grants g
      where g.grantee_id = viewer_id and g.target_id = target_id
    )
    or (
      company_dashboard_sections(viewer_id)
        && array['doorsKnockedToday', 'doorsKnocked', 'doorsKnockedRange', 'doorKnockGoals', 'knocksToApptRate']
      and not (select coalesce(excluded_from_leaderboard, false) from profiles where id = target_id)
    );
$$;

-- Carry over the old switch: team leads who had it keep seeing every
-- door-knock section. Then retire the flag.
insert into public.company_dashboard_access (user_id, sections)
select id, array['doorsKnockedToday', 'doorsKnocked', 'doorsKnockedRange', 'doorKnockGoals']
from public.profiles
where can_view_company_leaderboard and role = 'team_lead'
on conflict (user_id) do nothing;

update public.profiles set can_view_company_leaderboard = false where can_view_company_leaderboard;
