-- Speed: lead_notes / lead_history policies checked access with
-- `lead_id IN (SELECT leads.id FROM leads)`, which builds the full list of
-- leads the user can see (thousands, each through leads RLS) just to add
-- or read one note: ~340ms per note insert for a rep. EXISTS with the id
-- checks only the one lead. Same meaning: a row is allowed exactly when
-- its lead is visible to the user under leads RLS (lead_id is never null).
-- Also evaluates is_admin once per query, like the leads policies.
alter policy notes_select on public.lead_notes
  using ((deleted_at is null) and exists (select 1 from public.leads where leads.id = lead_notes.lead_id));

alter policy notes_insert on public.lead_notes
  with check ((user_id = auth.uid()) and exists (select 1 from public.leads where leads.id = lead_notes.lead_id));

alter policy history_select on public.lead_history
  using ((select is_admin(auth.uid())) or exists (select 1 from public.leads where leads.id = lead_history.lead_id));
