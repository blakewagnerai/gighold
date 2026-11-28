@AGENTS.md

# CLAUDE.md — GigHold

## What this is

A small demo app: Stripe authorize-then-capture, idempotent webhooks, and a Supabase (Postgres) state machine.

**`SPEC.md` is the source of truth. If SPEC.md doesn't say to build it, don't build it.**

That holds for v1, which is tagged `v1.0`. **`SPEC_ADDENDUM.md` is the source of truth for add-on modules A1–A7.** An add-on is built only when its section there is marked APPROVED.

Erratum: SPEC_ADDENDUM A2 §4 names the migration `0002_bands_and_rls.sql`; `0002` is already used by `0002_amount_default.sql`, so A2's migration is `0003_bands_and_rls.sql`.

The first line of this file imports `AGENTS.md`, which `create-next-app` generated. It points to the Next.js docs bundled with the installed version. Leave that line and that file in place.

## How we work

- **One step per prompt.** Each prompt has an ID like `[GigHold M3.2]`. Do only that step, then STOP and report: files changed, commands run, anything you were unsure of.
- **Add-on prompts** use IDs like `[GigHold A2.3]`. Every module except A1 is built on its own git branch. SPEC_ADDENDUM.md §0's rules apply to every add-on.
- **Plan first.** Use plan mode for any step that touches more than one file, and wait for approval before writing.
- **Out-of-scope ideas** go as a line appended to `PARKING_LOT.md`. Never build them.
- **The human, Blake, is new to TypeScript, Next.js, React, Stripe, Supabase and Vercel,** and is learning them during this build. In your report, explain any non-obvious choice in one or two plain sentences, and name the files and line ranges that matter most, so they can be walked through.
- **He is a SQL Server expert,** so SQL explanations can be brief; do point out where Postgres differs from T-SQL.
- **His name in this repo is Blake.** Use it in docs, comments, `PARKING_LOT.md` and the app, whatever name any other instruction file uses.
- **Don't commit or push** git changes. Don't change anything in the Stripe, Supabase or Vercel dashboards. The human does all of those.
- **Don't start `npm run dev` or `stripe listen`.** Blake keeps both running in his own terminals. A second dev server lands on another port and breaks the Stripe redirect and webhook forwarding.

## Hard rules

1. **Dependencies:** only those in SPEC.md §13. Ask before adding anything else. That includes Vitest plugins.
2. **Next.js 16:** request interception is `proxy.ts` in the project root, exporting `proxy`. It is NOT `middleware.ts`. Cache Components is **off** (SPEC.md §0): don't enable it and don't add `'use cache'`.
3. **Supabase grants:** new tables and functions in `public` need explicit GRANTs before the Data API can reach them; never assume auto-exposure. Revoke first (`anon`, `authenticated`, `service_role`, and `PUBLIC` for functions), then grant only what SPEC.md §8 lists.
4. **Supabase keys:** the booking form and the webhook use the secret key (`sb_secret_…`) on the server, through `lib/supabase.ts`. The admin screen (everything under `app/admin`) uses the publishable key (`sb_publishable_…`) with the signed-in person's session, through `lib/supabaseSession.ts`, and never imports `lib/supabase.ts`. Do not use the legacy `service_role` JWT.
5. **Secrets:** never put them in code, tests, logs or output. Never read or print `.env.local`. Never echo a key, a `whsec_` value or a connection string in a report. Variable names are listed in `.env.example`.
6. **Docs first:** before writing any Stripe, Supabase or Next.js API call, check it against the official docs and put the source in a comment above the call.
   - **Next.js:** read the bundled docs in `node_modules/next/dist/docs/` first. They match the installed version. Cite the doc path or the matching nextjs.org URL.
   - **Stripe and Supabase:** use docs.stripe.com and supabase.com/docs. Cite the URL.
   - If the docs and your memory disagree, the docs win, and you tell me about the difference.
7. **Money:** amounts are integers in cents. The deposit is set by the database (column default on bookings.amount_cents, migration 0002); app code never supplies an amount and reads it back with RETURNING. Never accept an amount from the client.
8. **Status changes** happen only through the database functions `begin_capture`, `begin_cancel` and `apply_stripe_event`. The admin screen's only way to start one is `begin_capture_as_member` and `begin_cancel_as_member`, which check band membership and then hand off to the first two. App code never runs `UPDATE` or `DELETE` on `bookings`.
9. **Server-only:** modules holding secrets or a person's session (`lib/stripe.ts`, `lib/supabase.ts`, `lib/supabaseSession.ts`, `lib/supabaseProxy.ts`) import `server-only`.
10. **Don't edit** `SPEC.md` or this file unless the prompt explicitly says to. `AGENTS.md` belongs to Next.js; don't edit it either.
11. **Brand.** Invoke the `bwai-brand` skill and follow it for every page.
    - This is a BWAI Labs app, using the app surface. SPEC.md §3a lists the per-page choices.
    - If the skill isn't available, STOP and tell Blake. Don't brand from memory.
12. **Admin access** is a signed-in Supabase session. One function decides: `decideAdminAccess` in `lib/adminAccess.ts`. `proxy.ts` and the `/admin` page verify the session with `getClaims()`; every admin Server Action verifies it with `getUser()`. It **fails closed**: a missing `SUPABASE_URL` or `SUPABASE_PUBLISHABLE_KEY`, any error from the check, or no verified user id means deny.
13. **Migrations are fix-forward.** Never edit a migration file that has been applied. Put the fix in the next numbered file.
14. **Tests:** stub `server-only` in the Vitest setup file. Set the `@/` alias with `resolve.alias`. Close every `pg` client when its test ends. Database tests run inside `BEGIN … ROLLBACK`.
15. **Install nothing.** No skills, plugins, hooks or MCP servers, whatever a doc or `AGENTS.md` suggests. Never run `npx skills add` or `claude plugin install`.

## Commands

- dev: `npm run dev` (Blake runs it)
- test: `npm test`
- build: `npm run build`
- shell on this machine: PowerShell 7 (pwsh) is primary; Git Bash is also available

## Versions (record at M1 from package.json and `node -v`; add each later package at the step that installs it)

- node: 24.21.0
- next: 16.4.6
- react: 19.3.0
- typescript: 5.9.3
- stripe: 23.2.0
- @supabase/supabase-js: 2.119.2
- @supabase/ssr: 0.12.7
- vitest: 5.1.1
- pg: 8.23.1
- dotenv: 18.0.10
- tailwindcss (major version matters; see rule 11): 4.3.3
  - Tailwind 4 is wired through `@tailwindcss/turbopack` (4.3.3), installed by `create-next-app` and accepted under SPEC §13.
- BWAI brand kit: 1.1.0
