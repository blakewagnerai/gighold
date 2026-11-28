-- 0003_bands_and_rls.sql  (GigHold A2.1)
--
-- The database side of add-on A2, band sign-in and row level security
-- (SPEC_ADDENDUM.md A2 sections 4-7):
--   1. tables public.bands (two fixed rows) and public.band_members, and a
--      new column public.bookings.band_id
--   2. row level security on the two new tables, and four SELECT policies
--      for the authenticated role
--   3. functions begin_capture_as_member and begin_cancel_as_member
--   4. revokes first, then only the grants the authenticated role needs
--
-- ADDITIVE ONLY (SPEC_ADDENDUM section 0, rule 5). Nothing v1 uses is
-- dropped, renamed or changed: the v1 tables keep their columns, and the v1
-- functions, trigger and grants are not touched. The live v1 app shares this
-- database and must keep working after this file has run.
--
-- Why the two new functions sit in public (A2 section 6). Supabase's guidance
-- is to keep security definer functions out of any schema the Data API
-- exposes, because whoever can reach the API can call them with the owner's
-- rights. These two are the exception on purpose: they ARE the API. Each one
-- checks the caller's band membership before it does anything, and EXECUTE
-- goes to the authenticated role alone.
--
-- File name: the A2 contract calls this file 0002_bands_and_rls.sql. 0002 was
-- already taken by 0002_amount_default.sql, so it is 0003 (CLAUDE.md erratum).
--
-- FROZEN ONCE APPLIED (CLAUDE.md rule 13). A fix goes in the next numbered
-- file.
--
-- This file contains no transaction statements. For a dry run in the Supabase
-- SQL Editor, Blake wraps it in an explicit transaction that he rolls back.

-- ===========================================================================
-- 1. Tables (A2 section 4)
-- ===========================================================================

-- The ids are fixed literals, not gen_random_uuid(), so that the default on
-- bookings.band_id below can name the first band in every environment.
create table public.bands (
  id   uuid primary key,
  name text not null
);

-- These rows must exist before bookings.band_id is added: its foreign key is
-- checked against every existing booking, and they all take the first id.
insert into public.bands (id, name) values
  ('00000000-0000-4000-8000-000000000001', 'Honky-Tonk Time Machine'),
  ('00000000-0000-4000-8000-000000000002', 'Streetlight Curfew');

-- Who belongs to which band. No rows are inserted here: they are environment
-- data, added by hand in the SQL Editor once the accounts exist.
-- Docs: https://supabase.com/docs/guides/database/postgres/row-level-security
--   (Add indexes) "a composite primary key indexes its first column and no
--   others". Every policy below filters this table on user_id, which is the
--   first column of the key, so the primary key is the index it needs.
create table public.band_members (
  user_id uuid not null references auth.users (id) on delete cascade,
  band_id uuid not null references public.bands (id),
  primary key (user_id, band_id)
);

-- Docs: https://www.postgresql.org/docs/17/sql-altertable.html
--   "When a column is added with ADD COLUMN and a non-volatile DEFAULT is
--   specified, the default is evaluated at the time of the statement and the
--   result stored in the table's metadata. That value will be used for the
--   column for all existing rows. ... In neither case is a rewrite of the
--   table required."
-- So every existing booking reads as the first band's, and v1's insert, which
-- does not name this column, takes the same default. service_role holds
-- INSERT on three named columns only (0001, 0002), so it cannot supply a
-- band_id of its own.
alter table public.bookings
  add column band_id uuid not null
    default '00000000-0000-4000-8000-000000000001'
    references public.bands (id);

-- Docs: https://supabase.com/docs/guides/database/postgres/row-level-security
--   (Add indexes) "Add an index on every column your policies filter on."
create index bookings_band_id_idx on public.bookings (band_id);

-- ===========================================================================
-- 2. Row level security and policies (A2 section 5)
-- ===========================================================================

-- bookings and stripe_events already have RLS on (0001).
alter table public.bands enable row level security;
alter table public.band_members enable row level security;

-- Docs: https://supabase.com/docs/guides/database/postgres/row-level-security
--   One policy per operation; always name the role with TO; read the caller
--   as (select auth.uid()) so it is worked out once per statement, not once
--   per row. auth.uid() is null when the request carries no user id, and
--   null never equals anything, so such a request matches no rows.
-- Docs: https://supabase.com/docs/guides/database/postgres/row-level-security-performance
--   (Avoid joins in policy expressions) membership is written as
--   "team_id in (select team_id from team_user where user_id = (select
--   auth.uid()))": a set built from the membership table, with no join back
--   to the table the policy protects.
-- Every policy is for SELECT only. With RLS on, an operation that has no
-- policy matches no rows, and no role holds a write grant in any case.
-- No policy reads a table whose own policy reads back, so there is no
-- recursion: bands and bookings read band_members; stripe_events reads
-- bookings.

-- A signed-in person can read their own membership rows, and no one else's.
create policy band_members_select_own
  on public.band_members for select
  to authenticated
  using ( user_id = (select auth.uid()) );

-- A signed-in person can read a band when they are a member of it.
create policy bands_select_member
  on public.bands for select
  to authenticated
  using (
    id in (
      select band_id
        from public.band_members
       where user_id = (select auth.uid())
    )
  );

-- A signed-in person can read a booking when they are a member of its band.
create policy bookings_select_member
  on public.bookings for select
  to authenticated
  using (
    band_id in (
      select band_id
        from public.band_members
       where user_id = (select auth.uid())
    )
  );

-- A signed-in person can read a webhook event when it points at a booking they can read.
-- The subquery runs as the caller, so the bookings policy above filters it.
-- An event with a null booking_id is "in" nothing, so nobody signed in sees it.
create policy stripe_events_select_member
  on public.stripe_events for select
  to authenticated
  using (
    booking_id in (select id from public.bookings)
  );

-- ===========================================================================
-- 3. Functions (A2 section 6)
-- ===========================================================================

-- Docs: https://supabase.com/docs/guides/database/postgres/row-level-security
--   (Use security definer functions) "Set search_path = '' on every security
--   definer function and schema-qualify the names inside it." The same
--   section warns: "A security definer function in an exposed schema is
--   callable over the Data API with the creator's privileges." See the
--   header for why these two are in public anyway.
--   Supabase's own example calls auth.uid() inside such a function; it reads
--   the request's token, not the role the function runs as.
-- Docs: https://supabase.com/docs/guides/api/securing-your-api
--   "RLS doesn't apply to functions, so grant execute only to the roles that
--   need to call them." Done in part 4.
-- The function runs as its owner, so its reads of bookings and band_members
-- are not filtered by the policies above; the membership test is written out
-- here instead. Returns NULL, and changes nothing, when there is no caller,
-- no such booking, or the caller is not a member of the booking's band.
-- Otherwise it hands off to v1's begin_capture, which is unchanged and still
-- returns NULL unless the booking is 'authorized'.
create function public.begin_capture_as_member(p_booking_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
begin
  if v_user_id is null then
    return null;
  end if;

  -- One test covers both "no such booking" and "not a member of its band".
  if not exists (
    select 1
      from public.bookings b
      join public.band_members m on m.band_id = b.band_id
     where b.id = p_booking_id
       and m.user_id = v_user_id
  ) then
    return null;
  end if;

  return public.begin_capture(p_booking_id);
end;
$$;

-- Same pattern and same docs as begin_capture_as_member, ending in v1's
-- begin_cancel.
create function public.begin_cancel_as_member(p_booking_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
begin
  if v_user_id is null then
    return null;
  end if;

  if not exists (
    select 1
      from public.bookings b
      join public.band_members m on m.band_id = b.band_id
     where b.id = p_booking_id
       and m.user_id = v_user_id
  ) then
    return null;
  end if;

  return public.begin_cancel(p_booking_id);
end;
$$;

-- ===========================================================================
-- 4. Revoke first, then grant (A2 section 7, CLAUDE.md rule 3)
-- ===========================================================================

-- Docs: https://supabase.com/docs/guides/api/securing-your-api
--   (Default privileges) depending on the project, a new table in public may
--   start with every privilege granted to anon, authenticated and
--   service_role. Revoking first gives the same result either way.
revoke all on table public.bands from anon, authenticated, service_role;
revoke all on table public.band_members from anon, authenticated, service_role;

-- Docs: https://supabase.com/docs/guides/api/securing-your-api
--   "New functions are callable by every role. Postgres grants execute to
--   PUBLIC through a global default", so PUBLIC is revoked as well as the
--   three Supabase roles.
revoke execute on function public.begin_capture_as_member(uuid)
  from public, anon, authenticated, service_role;
revoke execute on function public.begin_cancel_as_member(uuid)
  from public, anon, authenticated, service_role;

-- Docs: https://supabase.com/docs/guides/api/securing-your-api
--   (Grant access explicitly) grants decide whether a role can reach a table
--   at all; the policies in part 2 then decide which rows it gets.
grant select on table public.bands to authenticated;
grant select on table public.band_members to authenticated;
grant select on table public.bookings to authenticated;
grant select on table public.stripe_events to authenticated;

-- Docs: https://supabase.com/docs/guides/api/securing-your-api
--   "For functions, grant EXECUTE to the roles that should call them".
grant execute on function public.begin_capture_as_member(uuid) to authenticated;
grant execute on function public.begin_cancel_as_member(uuid) to authenticated;

-- service_role gets nothing new, and keeps every v1 grant. anon gets nothing.
-- No role gains UPDATE or DELETE on anything. A signed-in person cannot call
-- begin_capture, begin_cancel or apply_stripe_event directly: the only way
-- for them to change a booking is through the two functions above.
