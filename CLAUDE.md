# HomeHub: notes for Claude Code sessions

HomeHub (https://ourhomehub.nl) is a private household app for one family:
shared lists that learn shopping rhythms, a family calendar, chores and
routines, stars and rewards, budget, trips, a wall-tablet "board", weather and
smart-home appliances. `README.md` covers setup for humans; this file covers
how to work in the code.

## Working agreement (from Dewald, the owner)

- **Plan first.** For anything beyond a small fix, propose the architecture
  (tables, RLS, routes, screens) and wait for a yes before writing code.
- **Match existing patterns.** Find the nearest similar feature and copy its
  shape (migration layout, `use-*.ts` hook, page structure, tests).
- **Heavy comments with descriptive steps.** Every file opens with a doc
  comment saying what it is and who may use it. Inside functions, number the
  steps: `// Step 1: read the saved weather (none until a location is set).`
  SQL migrations use `-- STEP n: ...` section banners.
- **Full reprints** of changed code when showing it in chat, not partial diffs.
- **Be direct** and technically grounded.
- **Wording in the UI:** the app is "HomeHub". Call Jana by her name, never
  "au pair". Sentence case, plain verbs, no emojis on buttons.

## Hard rules

- **Never apply a migration to the live database** until Dewald says
  `run <file>.sql` for that file. Writing the migration file is fine.
- **Never print, paste or commit secrets.** API keys are set by Dewald in
  Vercel himself; don't ask him to paste them into chat.
- **No third-party passwords stored.** Integrations use OAuth; only revocable
  tokens go in Supabase Vault. Booking.com PINs are not stored.
- **No passport numbers, BSN or ID scans** in HomeHub. Member IDs hold only
  expiry dates and similar non-identifying details.
- **Children never see** budget, wallets, documents or IDs. Enforce it in RLS,
  not just by hiding UI.
- Commit and push only when asked. Commits end with the attribution lines the
  session provides.

## Stack

- Next.js 15 App Router, React 19, TypeScript, Framer Motion. Deployed on
  Vercel from `main` of `dewaldwasserfall/ourhomehub` (every push deploys).
- Supabase project `udmpomiftlivsunbbwyg` (Frankfurt): Postgres + RLS, Auth
  (Google sign-in + `app_allowlist`), Realtime, pg_cron, pg_net, Vault.
- Tests: Vitest. Database tests run the real migrations in PGlite.
- Household id (for SQL checks): `77971806-f1b6-4c10-a712-a5a20d9d84cc`.
  Members: Dewald (owner), Anél (adult), Jana (adult), Shannon and Lennon
  (children).

## Layout

```
supabase/migrations/      One file per feature, timestamp-prefixed, applied in order
src/app/(app)/            Signed-in screens; layout.tsx gates login + household
src/app/board/            Wall-tablet board: / is the clock, /today, /calendar
src/app/api/<feature>/    Server routes: OAuth connect/callback/disconnect, sync, cron
src/app/auth, login, onboarding, privacy
src/components/           UI pieces; components/board/ for the board
src/lib/                  Pure logic (*.ts, unit-tested) and data hooks (use-*.ts)
src/lib/supabase/         client.ts (browser), server.ts (RSC/routes), admin.ts (service role)
src/lib/<integration>/    bunq, calendar, google, smartthings, electrolux, weather, notify, push, assistant
tests/sql/engine.test.ts  All database tests
tests/unit/*.test.ts      One file per lib module
```

## Patterns to follow

**Migrations**
- Name: `supabase/migrations/YYYYMMDDHHMMSS_feature.sql`, timestamp after the
  latest file. Write them idempotently where practical (`create ... if not
  exists`, `create or replace`, `drop policy if exists`).
- Every new table: `enable row level security`, policies scoped with
  `household_id = public.current_household_id()`. Helpers that already exist:
  `current_household_id()`, `current_member_id()`, `current_member_role()`,
  `current_board_id()`, `can_see_finances()`, `can_see_trips()`,
  `can_see_trip(id)`, `can_see_list(id)`.
- Functions: `security definer`, `set search_path = ''`, fully qualified names,
  `revoke all ... from public` then grant only the RPCs the browser needs to
  `authenticated`.
- `households` uses **column-level grants**. A new column on `households` also
  needs `grant select (col)` / `grant update (col)` or reads and updates fail
  silently. Add it to `HOUSEHOLD_COLUMNS` in `src/lib/types.ts` too.
- Tables the UI watches live: `alter publication supabase_realtime add table ...`.
- **Add every new migration to the `files` list in `tests/sql/engine.test.ts`**
  (except ones needing Supabase-only features like `cron`/`net`), and add tests
  for its RLS and functions there.

**Roles**
- Roles: `owner`, `adult`, `child`; a paired board device acts as its own
  identity (`current_board_id()`). `src/lib/roles.ts` mirrors the database
  rules (`isAdult`, `canTick`, `canSeeFinances`, `canSeeTrips`) so the UI
  never shows a button the database would refuse.

**Client data**
- Hooks in `src/lib/use-*.ts`: `getSupabaseBrowserClient()`, a `reload`
  callback, then a Realtime channel filtered on `household_id` that calls
  `reload`. See `use-weather.ts`.
- Pure logic lives in a separate `src/lib/*.ts` with a matching unit test.

**Server routes and integrations**
- `getSupabaseServerClient()` for user-scoped work; `getSupabaseAdminClient()`
  (service role, bypasses RLS) only in server routes, never in client code.
- OAuth integrations follow `api/<name>/connect`, `oauth/callback` or
  `callback`, `disconnect`, `sync`. Tokens go in Vault.
- Scheduled work: Vercel crons in `vercel.json` (calendar, holidays) and
  pg_cron calling `/api/cron/notify` every 5 minutes with a Vault-stored
  bearer secret. The notify cron also refreshes weather. Cron routes check
  `CRON_SECRET`.
- Env vars (names only): `NEXT_PUBLIC_SUPABASE_URL`,
  `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`,
  `GOOGLE_CLIENT_ID/SECRET`, `CRON_SECRET`, `BUNQ_CLIENT_ID/SECRET`,
  `SMARTTHINGS_APP_ID/CLIENT_ID/CLIENT_SECRET`, `VAPID_PRIVATE_KEY`,
  `ANTHROPIC_API_KEY`, optional `SITE_URL`, `FAMILY_CALENDAR_ACCOUNT`.

**Board (wall tablet)**
- `/board` rests on the clock (digital/analogue, timer, stopwatch). Tapping
  shows tabs and buttons for a few seconds (`useBoardChrome` in
  `board-shell.tsx`). After 2 minutes idle any tab returns to the clock;
  the screen dims 22:00–06:30.

**Feature notes**
- Trips can be secret (a surprise): `can_see_trip()` hides them from chosen
  members; calendar entries for them stay vague.
- Lists can be private to their creator (adults only); private shopping lines
  are plain text and don't feed the prediction engine.
- Weather: Open-Meteo forecast + Buienradar rain, saved per household in
  `weather_snapshots`; location set in Household > Weather.
- bunq: every API request goes through `call()` in `src/lib/bunq/api.ts`,
  which refuses anything not on `BUNQ_ALLOWED_REQUESTS` (setup, sessions,
  read accounts, read payments). bunq's OAuth token itself can move money
  between own accounts, so never widen the allowlist without Dewald's say.
  `tests/unit/bunq-allowlist.test.ts` guards it.
- Finances (`/finances`): the owner's own main bunq account, owner only.
  `finance_settings` / `finance_payments` / `recurring_payments` are
  readable only by `member_id = current_member_id()`; the server creates the
  settings row and writes payments and balances (browser may change payday
  and its own fixed payments). Only used when the bunq connection was made
  by that same member. Keeps ~100 days of payments (date, amount, merchant;
  no descriptions or IBANs); a 13-month scan suggests fixed payments.
  "Left until payday" = balance minus confirmed fixed payments still due.

## Commands

```bash
npm run dev        # http://localhost:3000
npm test           # all tests (unit + SQL)
npm run test:sql   # database tests only
npm run typecheck
npx prettier --print-width 130 --write <files>   # formatting width used in this repo
```

Before pushing: `npm run typecheck && npm test`. After pushing, check the
deploy: `gh api repos/dewaldwasserfall/ourhomehub/commits/<sha>/status`.
