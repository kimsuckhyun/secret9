-- =============================================================================
--  SECRET 9 — policies.sql
--
--  * RLS is enabled on every public.s9_* table, with NO policies except a
--    read-only policy on s9_signals for anon/authenticated.
--  * Table/sequence privileges for anon/authenticated are revoked (Supabase
--    grants them by default), except SELECT on s9_signals.
--  * s9_signals is added to the supabase_realtime publication.
--  * EXECUTE on every s9_* function is revoked from PUBLIC/anon/authenticated;
--    only public.s9_call(jsonb) is granted. functions.sql repeats this block at
--    its end, so the load order schema → policies → functions → seed is safe.
--
--  Idempotent: safe to run again.
-- =============================================================================

-- 1) RLS on + privileges off for every s9_ table; drop any stray policies
do $$
declare
  t record;
  pol record;
begin
  for t in
    select c.relname
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind = 'r' and c.relname like 's9\_%'
  loop
    execute format('alter table public.%I enable row level security', t.relname);
    execute format('revoke all on table public.%I from public', t.relname);
    execute format('revoke all on table public.%I from anon, authenticated', t.relname);
  end loop;

  for t in
    select c.relname
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind = 'S' and c.relname like 's9\_%'
  loop
    execute format('revoke all on sequence public.%I from public', t.relname);
    execute format('revoke all on sequence public.%I from anon, authenticated', t.relname);
  end loop;

  for pol in
    select policyname, tablename from pg_policies
    where schemaname = 'public' and tablename like 's9\_%'
      and not (tablename = 's9_signals' and policyname = 's9_signals_read')
  loop
    execute format('drop policy %I on public.%I', pol.policyname, pol.tablename);
  end loop;
end $$;

-- 2) the only readable table: s9_signals (room_id, room_code, version, status, updated_at)
drop policy if exists s9_signals_read on public.s9_signals;
create policy s9_signals_read on public.s9_signals
  for select to anon, authenticated using (true);
grant select on table public.s9_signals to anon, authenticated;

-- 3) Realtime publication (Supabase creates it; plain Postgres may not have it)
do $$
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    create publication supabase_realtime;
  end if;
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime' and puballtables)
     and not exists (select 1 from pg_publication_tables
                     where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 's9_signals')
  then
    alter publication supabase_realtime add table public.s9_signals;
  end if;
end $$;

-- 4) function privileges: nothing but s9_call(jsonb) is callable from the API
do $$
declare
  f record;
begin
  for f in
    select p.oid::regprocedure as sig
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname like 's9\_%'
  loop
    execute format('revoke all on function %s from public', f.sig);
    execute format('revoke all on function %s from anon, authenticated', f.sig);
  end loop;
  if to_regprocedure('public.s9_call(jsonb)') is not null then
    execute 'grant execute on function public.s9_call(jsonb) to anon, authenticated';
  end if;
end $$;
