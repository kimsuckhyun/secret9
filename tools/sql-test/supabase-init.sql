-- Mimics the parts of a fresh Supabase database that SECRET 9 depends on.
-- Run as the postgres superuser BEFORE schema.sql / policies.sql / functions.sql / seed.sql.
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then
    create role anon nologin noinherit;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then
    create role authenticated nologin noinherit;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticator') then
    -- local-only password; PostgREST logs in as this role and switches to anon
    create role authenticator login noinherit password 'authenticator_local_only';
  end if;
end $$;
grant anon, authenticated to authenticator;

create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;
grant usage on schema extensions to anon, authenticated;
grant usage on schema public to anon, authenticated;

-- Supabase grants everything in public to the API roles by default.
-- Reproduce that so the revokes in policies.sql / functions.sql are really exercised.
alter default privileges in schema public grant all on tables    to anon, authenticated;
alter default privileges in schema public grant all on sequences to anon, authenticated;
alter default privileges in schema public grant all on functions to anon, authenticated;
