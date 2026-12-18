-- Site surveys, part 3: full tech lockdown. Part 2 only blocked inserts,
-- but a rep switched to site_survey_tech keeps their zip assignments (and
-- any appointment assignments), which would still let them read leads.
-- These restrictive policies keep the tech out of every sales table for
-- every operation, whatever other access they still hold.
-- `(select …)` makes Postgres evaluate the check once per query, not per row.
do $$
declare t text;
begin
  foreach t in array array[
    'leads', 'lead_notes', 'lead_history', 'lead_batches',
    'appointments', 'appointment_assignments', 'appointment_notes', 'appointment_history',
    'hics', 'hic_signers', 'hic_events', 'hic_settings_history', 'hic_notification_recipients',
    'hic_email_templates', 'hic_signing_rate_limits',
    'routes', 'door_knock_goals', 'door_knock_visibility_grants',
    'zip_assignments', 'notifications', 'special_lists', 'special_list_access', 'special_lead_sources',
    'company_dashboard_access'
  ] loop
    -- Tables only (door_knock_events is a view signed-in users can't read).
    if not exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
                   where n.nspname = 'public' and c.relname = t and c.relkind = 'r') then
      continue;
    end if;
    execute format('drop policy if exists %I on public.%I', t || '_no_site_survey_tech', t);
    execute format(
      'create policy %I on public.%I as restrictive for all to authenticated '
      'using ((select not public.is_site_survey_tech(auth.uid()))) '
      'with check ((select not public.is_site_survey_tech(auth.uid())))',
      t || '_no_site_survey_tech', t
    );
  end loop;
end $$;
