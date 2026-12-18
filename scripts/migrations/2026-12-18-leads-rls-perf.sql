-- Leads load speed. leads_select / leads_update called is_admin(auth.uid())
-- once per row (≈10k calls per page of the leads map). Wrapping it in a
-- scalar sub-select lets Postgres run it once per query. Who can see or
-- update which lead does not change: the expression is the same, only when
-- it's evaluated. Also adds an index matching the leads page's sort
-- (created_at desc, id) so each page doesn't sort every visible row.
do $$
declare
  pol text;
  expr text;
begin
  foreach pol in array array['leads_select', 'leads_update'] loop
    select pg_get_expr(p.polqual, p.polrelid) into expr
    from pg_policy p where p.polrelid = 'public.leads'::regclass and p.polname = pol;
    if expr is null then
      raise exception 'policy % not found', pol;
    end if;
    -- Idempotent: skip if already wrapped.
    if position('SELECT is_admin(auth.uid())' in expr) > 0 then
      continue;
    end if;
    if position('is_admin(auth.uid())' in expr) = 0 then
      raise exception 'policy % no longer calls is_admin(auth.uid()); review by hand', pol;
    end if;
    expr := replace(expr, 'is_admin(auth.uid())', '( SELECT is_admin(auth.uid()) AS is_admin)');
    execute format('alter policy %I on public.leads using (%s)', pol, expr);
  end loop;
end $$;

create index if not exists idx_leads_created_at_desc_id on public.leads (created_at desc, id);
