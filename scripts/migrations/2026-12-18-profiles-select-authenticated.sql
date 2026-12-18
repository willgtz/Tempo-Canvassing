-- Security: profiles_select allowed every role, including `anon` (anyone
-- holding the public anon key, without signing in), to read every staff
-- profile: names, emails, phones, roles. Limit it to signed-in users.
-- Signed-in behaviour is unchanged (same `true` rule for `authenticated`).
-- Unaffected: server code using the service role (public HIC signing and
-- appointment-request routes, edge functions), and every SECURITY DEFINER
-- function that reads profiles (is_admin and friends). Login reads the
-- profile after signInWithPassword, which already runs as `authenticated`.
alter policy profiles_select on public.profiles to authenticated;
