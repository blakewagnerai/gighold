# A2: Band sign-in and row level security: change record

Contract: `SPEC_ADDENDUM.md`, "A2 - Band sign-in and row level security" (approved 2026-11-24).

## 1. What was asked

Replace the one shared admin password with a sign-in per person, and let the database decide which bookings each signed-in person can see and act on.

## 2. What the agent did

By commit:

- `2931351` (A2.1): migration `0003_bands_and_rls.sql`. Two bands, the membership table, `bookings.band_id` with a default, four SELECT policies for `authenticated`, the functions `begin_capture_as_member` and `begin_cancel_as_member`, and revoke then grant.
- `54003d8` (A2.3): database tests D8-D11, and a test helper that acts as a signed-in person.
- `189ba0b` (A2.4): `@supabase/ssr` 0.12.7, the session client, the pure access decision function, and unit test U4.
- `69107b5` (A2.5): the sign-in page, the sign-in and sign-out Server Actions, and the session check in `proxy.ts`.
- `e9b1caf` (A2.6): `/admin` and its actions run as the signed-in person. v1's Basic Auth and `lib/adminAuth.ts` are removed.
- `7cf8b4e`: merge of `a2-sign-in` into `main` (`--no-ff`).
- This docs commit, on `main` after the merge.

Where the agent flagged something the plan missed, and what Blake decided:

- **No index on `stripe_events.booking_id`.** The `stripe_events` policy filters on that column, and Supabase's RLS guide says to index such columns. The contract is frozen, so it is parked in `PARKING_LOT.md`.
- **The JWT claims setting.** Supabase's docs and the prompt differed on how a test sets the signed-in person's claims. A self-check was added to the test helper, so a wrong setting fails loudly instead of passing quietly.
- **D8's reads.** They are filtered to the test's own rows, so real rows in the shared database cannot change the result.
- **Supabase's guide ignores the error from `getClaims()`.** Here the error is read, and any error means deny.
- **Cache headers.** Since 0.10.0, `@supabase/ssr` passes no-cache headers along with the cookies. The proxy copies both onto its responses.
- **The default redirect status, 307, replays a POST.** Blake chose 303, so the browser always follows with a GET.
- **Sign-out scope.** The default is global: it ends the person's sessions on every device. Blake kept it.
- **The session helper in the admin actions file** is not exported, so it is an ordinary server function and not a Server Action.

## 3. What Blake checked himself (2026-11-28)

Database:

- Reviewed migration 0003 line by line.
- Dry run inside `BEGIN` / `ROLLBACK`, with the rollback proven: the new tables and the new column were absent afterward.
- Applied it. A 12-row read-back of tables, RLS, policies and grants came back all true.
- Created the two sign-in users, confirmed at creation, then turned sign-ups off.
- Inserted the two membership rows by hand.
- Supabase's Security Advisor showed the two expected warnings for the member wrapper functions (deliberate, A2 §6), plus warnings on a Supabase platform function and on one Auth setting, and nothing on any other object of ours.

Proof the migration was additive: on the live v1 site, after the migration was applied, a new booking was placed and approved and reached `captured`, with `band_id` set to the first band by the default.

Locally:

- `npm test` (6 files, 27 tests) and `npm run build`.
- **S1:** with no session, `/admin` goes to sign-in. `curl` showed 303 and no `WWW-Authenticate` header.
- **S4:** a wrong password shows the one fixed message. An error parameter containing markup shows nothing.
- **S2 with E1:** the first band's member saw the band name and every booking. A fresh booking went authorized, capture pending, captured, and each event was processed once.
- **E3:** two tabs. One sent the capture; the other was told it was already in progress, and nothing was sent to Stripe. Stripe shows one capture.
- **S5:** Sign out returns to sign-in.
- **S3:** the second band's member saw their band name, and empty bookings and events tables.

The Stripe sandbox and the database are shared, so webhook events for the local checks were handled by the deployed webhook endpoint; A2 does not change the webhook route.

L4, live on gighold.vercel.app at deployment `7cf8b4e`, 2026-11-28, all passed:

- **S1:** `curl -sI /admin` returned 303 with `location: /admin/sign-in` and no `www-authenticate` header.
- **S2:** the first band's member saw the band name and every booking. A fresh booking placed on the live site went authorized, capture pending, captured after Approve.
- **S3:** the second band's member saw their band name, and empty bookings and webhook events tables.

## 4. How to roll it back

**The app:** `git revert -m 1 7cf8b4e`, or Vercel Instant Rollback to the last v1 deployment. `ADMIN_USER` and `ADMIN_PASSWORD` stay in Vercel, so v1's Basic Auth still works. The docs commit needs no rollback.

**The database:** migration 0003 is additive, and v1 runs unchanged on top of it (proven live, above), so it stays. Migrations are fix-forward; removing it would be a new numbered migration.

**The two sign-in users** can be deleted in the Supabase dashboard.
