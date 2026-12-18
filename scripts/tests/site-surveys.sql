-- Site survey database checks. Runs in a transaction that always rolls
-- back, so nothing is left behind:
--   supabase db query --linked -f scripts/tests/site-surveys.sql
-- Any failed check raises an exception naming it.
begin;

do $$
declare
  appt uuid;
  closer uuid;
  other_rep uuid;
  tech uuid;
  lead_line text;
  lead_zip text;
  s1 uuid;
  n int;
  t0 timestamptz := date_trunc('day', now()) + interval '2 days 17 hours'; -- ~9-10 AM PT, 2 days out
begin
  -- An appointment with a closer, and a rep who isn't on it.
  select aa.appointment_id, aa.user_id, l.address_line, l.zipcode
    into appt, closer, lead_line, lead_zip
  from appointment_assignments aa
  join profiles p on p.id = aa.user_id and p.role = 'rep' and p.active
  join appointments a on a.id = aa.appointment_id
  join leads l on l.id = a.lead_id
  where aa.role = 'closer' and l.address_line is not null
    and not exists (select 1 from hics h where h.appointment_id = a.id)
  limit 1;
  select p.id into other_rep from profiles p
  where p.role = 'rep' and p.active and p.id <> closer
    and not exists (select 1 from appointment_assignments x where x.appointment_id = appt and x.user_id = p.id)
  limit 1;
  -- Borrow another active rep as the tech (rolled back at the end).
  select p.id into tech from profiles p
  where p.role = 'rep' and p.active and p.id not in (closer, other_rep) limit 1;
  update profiles set role = 'site_survey_tech' where id = tech;

  insert into site_surveys (appointment_id, technician_id, scheduled_start, scheduled_end, arrival_window_start, arrival_window_end,
    created_by, created_via, address_line, zip)
  values (appt, tech, t0, t0 + interval '1 hour', t0, t0 + interval '2 hours', closer, 'rep', lead_line, lead_zip)
  returning id into s1;

  -- 1. Double booking is refused…
  begin
    insert into site_surveys (technician_id, scheduled_start, scheduled_end, arrival_window_start, arrival_window_end, created_by, created_via)
    values (tech, t0 + interval '30 minutes', t0 + interval '90 minutes', t0, t0 + interval '2 hours', tech, 'admin');
    raise exception 'FAIL double booking was allowed';
  exception when exclusion_violation then
    raise notice 'PASS double booking refused';
  end;
  -- … unless it's the tech's own override.
  insert into site_surveys (technician_id, scheduled_start, scheduled_end, arrival_window_start, arrival_window_end, created_by, created_via, tech_override)
  values (tech, t0 + interval '30 minutes', t0 + interval '90 minutes', t0, t0 + interval '2 hours', tech, 'tech', true);
  raise notice 'PASS tech override can overlap';

  -- 2. One live survey per appointment.
  begin
    insert into site_surveys (appointment_id, technician_id, scheduled_start, scheduled_end, arrival_window_start, arrival_window_end, created_by, created_via)
    values (appt, tech, t0 + interval '1 day', t0 + interval '1 day 1 hour', t0, t0 + interval '2 hours', closer, 'rep');
    raise exception 'FAIL second survey on one appointment was allowed';
  exception when unique_violation then
    raise notice 'PASS one survey per appointment';
  end;

  -- 3. Rep visibility: the closer sees it, another rep doesn't.
  perform set_config('request.jwt.claims', json_build_object('sub', closer, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  select count(*) into n from site_surveys where id = s1;
  if n <> 1 then raise exception 'FAIL closer cannot see their survey'; end if;
  execute 'reset role';
  perform set_config('request.jwt.claims', json_build_object('sub', other_rep, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  select count(*) into n from site_surveys;
  if n <> 0 then raise exception 'FAIL another rep can see % surveys', n; end if;
  select count(*) into n from technician_availability_rules;
  if n <> 0 then raise exception 'FAIL a rep can read availability'; end if;
  execute 'reset role';
  raise notice 'PASS rep visibility isolation';

  -- 4. Tech: sees every survey, no leads/appointments, can't add leads.
  perform set_config('request.jwt.claims', json_build_object('sub', tech, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  select count(*) into n from site_surveys;
  if n < 2 then raise exception 'FAIL tech sees only % surveys', n; end if;
  select count(*) into n from leads;
  if n <> 0 then raise exception 'FAIL tech can read % leads', n; end if;
  select count(*) into n from appointments;
  if n <> 0 then raise exception 'FAIL tech can read % appointments', n; end if;
  begin
    insert into leads (address_line, zipcode, is_manual, entered_by) values ('1 Test St', '89101', true, tech);
    raise exception 'FAIL tech could add a lead';
  exception when insufficient_privilege then
    raise notice 'PASS tech cannot add leads';
  end;

  -- 5. Address matching (as the tech): the lead's address, typed
  -- differently, is an exact match.
  select count(*) into n from site_survey_address_matches(upper(replace(lead_line, ' St', ' Street')), lead_zip)
    where appointment_id = appt and match_type = 'exact';
  if n <> 1 then raise exception 'FAIL address match for % %', lead_line, lead_zip; end if;
  execute 'reset role';
  raise notice 'PASS address matching';

  -- A rep can't call the matcher.
  perform set_config('request.jwt.claims', json_build_object('sub', closer, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  begin
    perform site_survey_address_matches('1 Main St', '89101');
    raise exception 'FAIL rep could run address matching';
  exception when raise_exception then
    if sqlerrm like 'FAIL%' then raise; end if;
    raise notice 'PASS rep cannot run address matching';
  end;
  execute 'reset role';

  -- 6. Normalization.
  if normalize_address('123 North Main Street, Apt #4', '89123-1234') <> '123 n main st unit 4 89123' then
    raise exception 'FAIL normalize_address: %', normalize_address('123 North Main Street, Apt #4', '89123-1234');
  end if;
  raise notice 'PASS address normalization';

  -- 7. Deleting the appointment keeps the survey and flags it.
  delete from appointments where id = appt;
  select count(*) into n from site_surveys where id = s1 and appointment_id is null and needs_review = 'appointment_deleted';
  if n <> 1 then raise exception 'FAIL survey not flagged after appointment delete'; end if;
  raise notice 'PASS deleted appointment flags the survey';

  raise notice 'ALL SITE SURVEY DB CHECKS PASSED';
end $$;

rollback;
