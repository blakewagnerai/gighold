# GigHold

## What it is

GigHold is a small demo app I built to show how I work with AI coding agents: I write a clear plan, direct Claude Code one step at a time, read what it produced with a critical eye, and verify each step before it ships. It shows one Stripe payment pattern done properly: put a hold on a card, wait for a person to approve, then charge it. A customer asks a band to play a date and puts a $150 deposit on hold. The band approves, which charges the hold, or declines, which releases it. No money moves until someone decides.

GigHold demonstrates four things. 
- The card is held, not charged, until approval. 
- A webhook that Stripe delivers twice is processed once. 
- The database, not the app, decides which status changes are legal. 
- There are tests for the money rules, including one that proves the app can't change a booking's status directly. It runs in Stripe's sandbox only. No real cards.

GigHold is a BWAI Labs app, so it ships in my shop's own brand.

## Live demo and stack

**Live demo:** https://gighold.vercel.app

It runs against a Stripe sandbox only. No real money moves, and only [Stripe test cards](https://docs.stripe.com/testing) work.

**Companion app:** [gighold-toolkit](https://github.com/blakewagnerai/gighold-toolkit), an Express API and a React workbench on Render that drafts short messages with an LLM. It is add-on A3, with its own repository, spec and tests.

| Piece | Version |
|---|---|
| Node.js | 24 |
| Next.js (App Router, `proxy.ts`) | 16.4.6 |
| React, React DOM | 19.3.0 |
| TypeScript | 5.9.3 installed (`^5`) |
| Stripe Node SDK (`stripe`) | 23.2.0 |
| Supabase client (`@supabase/supabase-js`) | 2.119.2 |
| Supabase session helper (`@supabase/ssr`) | 0.12.7 |
| `server-only` | 0.0.1 |
| Tailwind CSS, `@tailwindcss/turbopack` | 4.3.3 |
| Vitest | 5.1.1 installed (`^5.1.1`) |
| `pg` (database tests only) | 8.23.1 installed (`^8.23.1`) |
| `dotenv` (tests only) | 18.0.10 installed (`^18.0.10`) |

The database is Supabase Postgres. The app is hosted on Vercel.

## Booking states

```mermaid
stateDiagram-v2
  [*] --> pending_payment: booking created
  pending_payment --> authorized: webhook amount_capturable_updated
  pending_payment --> canceled: webhook canceled (PaymentIntent canceled before authorization)
  authorized --> capture_pending: admin Approve (begin_capture)
  authorized --> cancel_pending: admin Decline (begin_cancel)
  authorized --> canceled: webhook canceled (hold expired)
  capture_pending --> captured: webhook succeeded
  capture_pending --> canceled: webhook canceled (hold expired mid-capture)
  cancel_pending --> canceled: webhook canceled
  captured --> [*]
  canceled --> [*]
```

There are six statuses: `pending_payment`, `authorized`, `capture_pending`, `captured`, `cancel_pending` and `canceled`. Any other transition raises an error in the database trigger (`bookings_guard`).

## How this can't charge twice

Six layers, each independent of the others.

1. **Compare-and-set in the database.** `begin_capture` (`supabase/migrations/0001_init.sql`) moves a booking from `authorized` to `capture_pending` only if it is still `authorized`, and returns the PaymentIntent id only to the caller that made the move. A second click or a second tab gets `NULL`, and `app/admin/actions.ts` then makes no Stripe call. Since add-on A2, the admin screen reaches `begin_capture` through `begin_capture_as_member`, which checks band membership first and then hands off. Proven by test D3 and manual check E3.
2. **Stripe idempotency key.** The capture call carries the key `capture:<booking id>`, built by `idempotencyKey` in `lib/bookingStatus.ts`, so a retried request gets the first response back instead of capturing again. Test U2 checks that the key is deterministic and differs from the cancel key.
3. **Event dedupe in the same transaction as the status change.** `apply_stripe_event` records each Stripe event id in `stripe_events` and returns `duplicate` for a second delivery before it touches the booking. Proven by test D4 and by replaying an event locally (E2) and live (L2).
4. **The trigger.** `bookings_guard` rejects any status change outside the eight arrows above, and any change to `amount_cents`, even from the table owner in a manual SQL session. Tests D1 and D2.
5. **Stripe itself.** A PaymentIntent can be captured only "when its status is `requires_capture`"; otherwise Stripe "returns an error if the PaymentIntent isn't capturable". Source: https://docs.stripe.com/api/payment_intents/capture
6. **`payment_intent_id` is unique.** A unique constraint on `bookings.payment_intent_id` (migration 0001) means one PaymentIntent can never be attached to two bookings.

## Where the deposit amount lives

The deposit lives in the database, not in app code.

- `bookings.amount_cents` has `DEFAULT 15000` ($150.00, in cents).
- Migration `0002_amount_default.sql` revokes `service_role`'s column-level INSERT on `amount_cents`, so the app's database role cannot supply an amount at all.
- `createBooking` (`app/actions.ts`) inserts three columns (`customer_name`, `customer_email`, `event_date`) and reads `amount_cents` and `currency` back with `RETURNING`. Those two values become the `unit_amount` and `currency` of the Stripe Checkout Session.
- Test D7b proves that an INSERT naming `amount_cents` is denied for `service_role`, and that an INSERT without it gets 15000 from the default.

This replaces the "server-side constant" in SPEC §3, so the database, not app code, owns the price. Nothing from the browser is ever read as an amount.

## Security

- **Revoke, then grant.** Migration 0001 first revokes everything on both tables from `anon`, `authenticated` and `service_role`, and EXECUTE on every function from those three roles and from `PUBLIC`. It then grants `service_role` only what the app needs. Migration 0003 does the same for the two new tables and the two member wrapper functions, then grants `authenticated` SELECT on the four tables and EXECUTE on the two wrappers, and nothing else.
- **Row level security is on for all four tables.** `bands`, `band_members`, `bookings` and `stripe_events` each have one SELECT policy, for the `authenticated` role only, keyed to band membership: a signed-in person reads their own membership row, their band, their band's bookings, and the webhook events of those bookings. No policy allows INSERT, UPDATE or DELETE, and `anon` has no policy and no grant (tests D6, D8, D10).
- **No app role has UPDATE or DELETE on `bookings`:** not `service_role` (test D7), not `authenticated` (test D11). A status changes only through `begin_capture`, `begin_cancel` and `apply_stripe_event`.
- **The admin screen starts a status change only through `begin_capture_as_member` and `begin_cancel_as_member`.** Each checks that the caller is a member of the booking's band, then hands off to `begin_capture` or `begin_cancel`. A signed-in person cannot call those two directly (test D11).
- **Secret keys and sessions are server-only.** `lib/stripe.ts`, `lib/supabase.ts`, `lib/supabaseSession.ts` and `lib/supabaseProxy.ts` import `server-only`, so importing any of them from a Client Component fails the build. No Supabase client runs in the browser.
- **Two Supabase keys, two jobs.** The booking form and the webhook use the secret key (`sb_secret_…`, not the legacy `service_role` JWT). The admin screen uses the publishable key with the signed-in person's session, and never imports the secret-key client, so row level security decides what it can read.
- **The webhook signature is verified on the raw body.** `app/api/stripe/webhook/route.ts` reads `request.text()` and passes it to Stripe's `constructEvent` before anything parses it. A bad or missing signature gets a 400 and no database call (test U3).
- **Admin access is a signed-in Supabase session, checked three times.** `proxy.ts` and the top of the `/admin` page verify the session with `getClaims()`, which checks the token's signature. Every admin Server Action verifies it with `getUser()`, which asks Supabase and so notices a session that was ended elsewhere. All three pass what they learned to one function, `decideAdminAccess` in `lib/adminAccess.ts` (test U4).
- **It fails closed.** A missing `SUPABASE_URL` or `SUPABASE_PUBLISHABLE_KEY`, any error from the check, or no verified user id means deny. On deny, the proxy answers 303 to `/admin/sign-in`, an address built from a constant and never from the request; the page redirects there too, and an action throws before any database or Stripe call.
- **Signed in is not the same as having access.** Which rows a person sees is the database's decision. A signed-in person with no band sees no bookings (test D10).
- Card details never reach the app. Payment happens on Stripe-hosted Checkout.

## Running it locally

You need Node 24, a Stripe sandbox, a Supabase project and the Stripe CLI.

1. Install the packages:

   ```
   npm install
   ```

2. Copy `.env.example` to `.env.local` and fill in every value. `.env.local` is gitignored.

   | Name | What it is |
   |---|---|
   | `STRIPE_SECRET_KEY` | the sandbox secret key (starts `sk_test_`) |
   | `STRIPE_WEBHOOK_SECRET` | the signing secret (starts `whsec_`) from `stripe listen` |
   | `SUPABASE_URL` | the project URL |
   | `SUPABASE_PUBLISHABLE_KEY` | the publishable key (starts `sb_publishable_`), used by the admin screen |
   | `SUPABASE_SECRET_KEY` | the secret key (starts `sb_secret_`) |
   | `DATABASE_URL` | the session pooler connection string. **Tests only**; the app never reads it |
   | `SITE_URL` | `http://localhost:3000` |

3. Apply the migrations (see below).

4. Create the people who can sign in. In the Supabase dashboard, under Authentication, add each user with a password, confirmed at creation, then turn "Allow new users to sign up" off. Then put each user in a band, in the SQL Editor:

   ```sql
   insert into public.band_members (user_id, band_id)
   values ('<user id from the Users page>', '<band id from public.bands>');
   ```

   There is no sign-up page. A user with no `band_members` row can sign in but sees no bookings.

5. Start the app:

   ```
   npm run dev
   ```

6. In a second terminal, forward Stripe's webhooks to it:

   ```
   stripe listen --forward-to localhost:3000/api/stripe/webhook --events payment_intent.amount_capturable_updated,payment_intent.succeeded,payment_intent.canceled
   ```

   Careful: the banner `stripe listen` prints includes the signing secret. Don't paste that output into a chat, an issue or a screenshot.

**Migrations.** The files in `supabase/migrations/` are applied by hand, in number order, in the Supabase SQL Editor. Each one is first dry-run inside `BEGIN; … ROLLBACK;`, then run for real. A file is never edited after it has been applied; a fix goes in the next numbered file.

## Tests

```
npm test
```

This runs the unit tests, the guard tests and the database tests: 6 files, 27 tests. For the database tests, `DATABASE_URL` must be the Supabase **session pooler** string. Each database test runs inside `BEGIN … ROLLBACK` and closes its connection, so nothing persists.

**Unit tests** (`tests/unit.test.ts`; no network, no database):

- **U1:** `canTransition` is true for exactly the 8 allowed transitions and false for the other 28 pairs.
- **U2:** idempotency keys are deterministic, and the capture key differs from the cancel key.
- **U3:** the webhook route returns 400 for an invalid or missing signature and makes no database call. A control case sends a correctly signed body and expects the database stand-in to be called, which proves the "no database call" assertion can fail.
- **U4** (`tests/access.test.ts`, add-on A2): `decideAdminAccess` denies when the Supabase settings are missing, when the session check returned nothing or any error, and when the user id is missing, empty or not a string. It allows only a verified, non-empty user id.

**Guard tests** (`tests/guard.test.ts`, add-on A1; no network, no database):

- **G1:** no `.ts` or `.tsx` file under `app/` or `lib/`, nor `proxy.ts`, updates or deletes `bookings` directly.
- **G2:** the scanner flags a sample of each forbidden pattern and passes two allowed samples, which proves G1 can fail.

**Database tests** (`tests/db.d1-d7.test.ts`):

- **D1:** the trigger rejects `pending_payment → captured`.
- **D2:** the trigger rejects a change to `amount_cents`.
- **D3:** `begin_capture` returns the PaymentIntent id once, then `NULL`; the status is `capture_pending`.
- **D4:** the same event id twice returns `processed`, then `duplicate`; `delivery_count` is 2; the status changed once.
- **D5:** an out-of-order event (`succeeded` while `authorized`) is `ignored`, and the status is unchanged.
- **D6:** role `anon` cannot SELECT from `bookings`.
- **D7:** role `service_role` cannot UPDATE or DELETE rows in `bookings`.
- **D7b:** role `service_role` cannot INSERT `amount_cents`; without it, the default sets 15000.

**Database tests, add-on A2** (`tests/db.d8-d11.test.ts`). Each test creates its own users, memberships and bookings inside its transaction, and acts as a signed-in person by switching to the `authenticated` role:

- **D8:** a member of band A reads band A's booking and its webhook event, and reads neither band B's booking nor its event.
- **D9:** `begin_capture_as_member` on another band's authorized booking returns `NULL` and changes nothing; on the member's own band's booking it returns the PaymentIntent id, and the status becomes `capture_pending`.
- **D10:** a signed-in person with no membership reads no bookings and gets `NULL` from both wrapper functions.
- **D11:** a signed-in member is refused, with a permission error, on a direct UPDATE of `bookings` and on a direct call to `begin_capture`.

`tests/db.smoke.test.ts` holds one more test: it connects and checks that both tables exist.

**Manual checks.** All passed.

- E1–E5, local, with the Stripe CLI forwarding webhooks: passed 2026-11-25. Happy path, replayed event, double approve in two tabs, decline, and a declined card.
- L1–L3, live on Vercel: passed 2026-11-26. Happy path, replayed event, and decline.
- S1–S5 (add-on A2), local: passed 2026-11-28. No session goes to sign-in, the first band's member sees and approves their band's bookings, the second band's member sees none, a wrong password gets one fixed message, and Sign out returns to sign-in.
- E1 and E3 again under sign-in, local: passed 2026-11-28.
- L4 under sign-in (S1, S2 and S3), live: passed 2026-11-28.

## Known limitations

- An abandoned Checkout leaves the booking `pending_payment` forever. Stripe creates no PaymentIntent until the card is submitted, so there is no event to react to.
- A failed capture leaves the booking `capture_pending`; a failed decline leaves it `cancel_pending`. There is no retry button.
- If the Stripe call fails after the booking insert, the booking stays `pending_payment`, because app code cannot delete. If the insert commits but its response is lost, the log shows `bookingId` null though a row exists.
- If `begin_capture` commits but its response is lost, the admin sees "Nothing was sent to Stripe" (true), but the booking is already `capture_pending` with no capture coming.
- If Stripe captures but its response is lost, the admin sees a failure notice; the `payment_intent.succeeded` webhook still moves the booking to `captured`. The notice is a snapshot; the webhook is the truth.
- A double-click on "Continue to payment" can create two bookings and two Checkout Sessions.
- No rate limiting.
- Link is turned off in the Stripe sandbox, because Link holds don't expose `capture_before`. Other wallets still appear at Checkout and would give an authorized booking with no hold-expiry date (logged as `captureBeforeMissing`). The demo and the tests use the card form.
- One shared environment: local and production use the same Stripe sandbox and the same Supabase project, so local bookings' events also reach the production webhook (deduped, harmless).
- Reconciliation against Stripe, hold-expiry alerts and abandoned-checkout cleanup are not built.
- The `/admin` page and the proxy trust a verified token until it expires, so a session ended elsewhere is noticed by the money actions (Approve and Decline) before it is noticed by the page.
- Signing out while Supabase is unreachable leaves the person signed in: the sign-out call fails and the session cookies stay in place.
- The secret key can still call `begin_capture` and `begin_cancel` directly. Revoking that is a one-line migration; it is kept so production can be rolled back to `v1.0`, where the admin screen depends on it.
- Supabase's leaked-password protection is off on this project.
- The database-error screen on `/admin` has no Sign out button.

## Deviations from SPEC.md v1.2

`SPEC.md` is frozen, so the places where the shipped app differs from it are recorded here.

- **The deposit amount is in the database,** not a server-side constant. See "Where the deposit amount lives".
- **`vitest.config.mts` instead of `vitest.config.ts`.** The `.mts` extension clears a Vite ESM warning.
- **Link is turned off** in the Stripe sandbox. See "Known limitations".
- **An extra admin notice code, `db-error`,** for failures that happen before the Stripe call.
- **In v1, the `/admin` page refused with 404,** not 401. Add-on A2 replaced that: the page now redirects to `/admin/sign-in`. See "Security".
- **INSERT on `bookings` is granted per column,** not on the whole table as SPEC §8 says: three columns after migration 0002. An insert that names `status`, `amount_cents` or any other column is refused.
- **EXECUTE on the trigger function `bookings_guard()` is revoked** from every role, beyond the three functions SPEC §8 lists.
- **`apply_stripe_event` will not authorize a booking without a PaymentIntent id.** The update has an extra `p_payment_intent_id is not null` guard that the SPEC §7 table does not have.
- **Two tests beyond SPEC §11's list:** D7b and the connection smoke test.
- **Tailwind is wired through `@tailwindcss/turbopack`,** as installed by `create-next-app` 16.4.6, rather than the PostCSS plugin SPEC §13 names. Accepted as scaffold-installed.

**Add-on A2** replaces the SPEC.md items listed in `SPEC_ADDENDUM.md` A2 §12: admin access, the RLS policies, the environment variables and one dependency. The build differs from the A2 contract in three places:

- **The migration is `0003_bands_and_rls.sql`,** not `0002`. That number was already taken by `0002_amount_default.sql`.
- **The proxy redirects with 303,** not the default 307, so a POST with no session is never replayed at the sign-in page.
- **No index on `stripe_events.booking_id`,** though its policy filters on that column. Parked in `PARKING_LOT.md`.

## How it was built

I built GigHold with Claude Code over four days in November 2026, v1.0 in the first three, from a written spec that I produced with Claude before I started. I had never written TypeScript, Next.js or React before this build. I am a career developer.  My 20+ years of SQL Server are a big part of why the money rules live in Postgres.

The process was deliberately slow. SPEC.md was frozen before the first line of code. CLAUDE.md holds the rules the agent works under: a dependency allowlist, docs before code, no direct UPDATE or DELETE on bookings, and no secrets in code. Each step was one prompt with an ID, a list of files the agent was allowed to touch, and a hard stop. I reviewed every plan, approved every file write, compared the agent's report against git status, and ran every acceptance check myself. A step wasn't done because the agent said so. Everything produced by Claude Code was double checked by Claude Desktop, and manual review was done by me.

Two things changed along the way, and both are recorded above. The spec put the deposit amount in app code. While learning how Stripe amounts work, I moved it into the database, so the app can't write a different price. Then a test payment went through Stripe Link, which doesn't report when a hold expires, so Link is turned off.

Where the agent's output and the official docs disagreed, the docs won, and the difference was recorded.