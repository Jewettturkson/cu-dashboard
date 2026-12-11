# Tallybead

(The repository is still named `cu-dashboard`. The logo files and the script that builds them are in `docs/brand/`.)

Record-keeping for susu collection at credit unions. Mobile bankers log deposits on their phones (online or offline), the office approves withdrawals and reconciles cash at the end of the day, and every client can get an SMS receipt in place of a paper susu book.

It records money; it does not move it. No funds pass through this system.

## What is in it

| Screen | Who | What it does |
|---|---|---|
| `/collect` | Banker | Daily route with ticks for clients already collected, deposit entry, withdrawal requests. Works offline for deposits. |
| `/` | Admin | Today's and this month's collections, pending withdrawals to approve, recent activity. |
| `/clients`, `/clients/[id]` | Admin | Client book, balances, full history, banker assignment, corrections. |
| `/clients/import` | Admin | CSV import with opening balances and banker assignment. |
| `/transactions` | Admin | Filterable ledger. |
| `/reconciliation` | Admin | Per-banker cash and MoMo totals for a day, expected cash on hand, printable. |
| `/bankers` | Admin | Create and deactivate mobile bankers and their logins. |
| `/audit` | Admin | Every action, who did it and when. |
| `/settings` | Admin | SMS receipt settings. |

## Rules the database enforces

These live in SQL (triggers, constraints and row-level security), so no screen or API call can skip them.

- **The ledger is append-only.** Entries are never edited or deleted. A mistake is fixed with a reversal entry that undoes it, with a reason. Both stay on record.
- **Balances cannot go negative**, and a balance only changes through a ledger entry.
- **Withdrawals move money only when an admin approves them.**
- **Bankers** can record deposits under their own name and request withdrawals. They cannot read balances in bulk, see other bankers' entries, or correct anything.
- **Each credit union sees only its own data.**
- **Totals are computed in the database**, so reports stay correct at any volume.

## Stack

Next.js 16 (App Router), React 19, TypeScript, Tailwind 4, Supabase (Postgres, Auth, row-level security). Installable as a PWA.

> Next.js 16 has breaking changes from earlier versions. Read the relevant guide in `node_modules/next/dist/docs/` before changing framework-level code (see `AGENTS.md`).

## Run it locally

1. `npm install`
2. Copy `.env.local.example` to `.env.local` and fill in the three values.
3. In the Supabase SQL editor, run `supabase/schema.sql`, then every `supabase/migration-*.sql` file in number order (002 to 011).
4. Make your login an admin using the snippet at the bottom of `supabase/migration-002-roles-rls.sql`.
5. `npm run dev` and open http://localhost:3000.

## Checks

```bash
npm test          # database rules and offline-sync rules
npx tsc --noEmit  # types
npm run lint
npm run build
```

`npm test` loads `schema.sql` and every migration into an in-process Postgres and exercises them as real signed-in users, so it also proves a new migration applies cleanly on top of the others. It does not touch your Supabase project.

The same four checks run automatically on every pull request and every push to `main` (`.github/workflows/ci.yml`).

## Demo data

```bash
npm run demo:seed > demo-seed.sql
```

Writes SQL for a self-contained **Demo Credit Union**: 300 members, 6 mobile bankers and about four months of deposits, withdrawals and corrections, ending yesterday. Run the file against the database as its owner (the Supabase SQL editor, or `psql`). It replaces the demo organization's data and touches no other organization. The file is close to 4 MB, so `psql` is the safer route if the SQL editor struggles with it; `--members` and `--days` make it smaller.

Nothing in it is real. Phone numbers start with 099 (not a Ghanaian network) and account and staff numbers start with `DEMO-`. The same `--seed` and date always give the same data.

The data is shaped so that reports have something to show: some members save daily, some weekly, some are drifting away and a few have stopped; one mobile banker (`DEMO-B05`) enters most deposits in a burst at the end of the day and is corrected far more often than the others.

## Public demo

The sign-in page offers "Try it without an account". How it works:

- The demo is one organization in the same database, flagged `is_demo` (migration 012). Row-level security keeps it apart from every real organization, exactly as it keeps two credit unions apart.
- Each visitor gets their own anonymous Supabase login. There is no shared demo password.
- A visitor can do what a manager or mobile banker can do, except: add or change mobile bankers, change SMS settings, or grow the demo past 1,000 members or 60,000 ledger entries. These limits are enforced in the database.
- `/api/demo/reset` wipes and reloads the demo (250 members, 90 days). `vercel.json` runs it every night at 03:30 UTC. Deposits for today and tomorrow are planned around the clock (Sundays included, unlike the history) and released as their time comes, so a visitor in any time zone finds a day in progress.

Setup, once:

1. Run `supabase/migration-012-per-org-uniqueness-and-demo.sql`.
2. In Supabase: Authentication, Sign In / Providers, turn on **Allow anonymous sign-ins**.
3. In Vercel: add an environment variable `CRON_SECRET` (any long random string), then redeploy. Without it the nightly reset is refused.
4. Load the demo the first time: signed in as an admin of a real organization, send `POST /api/demo/reset`.

### Bot check on sign-in (optional, recommended once the demo link is public)

Without it, a script can create anonymous demo logins as fast as Supabase's rate limit allows (30 an hour per IP address by default). The check is Cloudflare Turnstile. It usually stays invisible.

Do these in order. Turning the Supabase switch on before the site key is live locks everyone out of signing in, real accounts included.

1. Cloudflare dashboard, Turnstile: add a widget for the site's hostname (and `localhost` for development). Copy the site key and the secret key.
2. Vercel: add `NEXT_PUBLIC_TURNSTILE_SITE_KEY` (the site key, which is public) and redeploy. Sign in once to confirm nothing changed.
3. Supabase: Authentication, Attack Protection, turn on CAPTCHA protection, choose Turnstile, paste the secret key.
4. Check both a password sign-in and a demo entry.

Preview deployments have different hostnames. With the Supabase switch on, signing in on a preview fails unless that hostname is added to the Turnstile widget.

Set `NEXT_PUBLIC_DEMO=off` to hide the demo on a deployment that should not offer it.

When a real credit union signs on, give it its own Supabase project. Do not keep members' records in a database that also serves a public demo.

## Before a pilot

- [ ] All migrations (002 to 011) applied on the live database.
- [ ] `SUPABASE_SERVICE_ROLE_KEY` set on the host, so banker logins can be created and locked.
- [ ] A paid Supabase plan. The free tier pauses idle projects and has no point-in-time backups.
- [ ] The union's name set on its `organizations` row; client book imported; bankers created; clients assigned to bankers.
- [ ] SMS receipts switched on in `/settings` with the union's own Arkesel account and an approved sender ID, and one test receipt confirmed on a real phone.
- [ ] The collect screen installed and tested on the bankers' actual Android phones, including a deposit taken with no signal.
- [ ] Repository set to private.

## Known limits

- An offline deposit is dated when it was collected, so it lands on the right day's reconciliation even if it syncs the next morning. That means a day's report can still change after it is printed. Bankers should sync before handing in cash; the audit log shows when each entry actually arrived.
- SMS delivery failures are not shown in the app. Check the Arkesel dashboard.
- Onboarding a second credit union is a manual SQL runbook (end of `supabase/migration-006-multi-tenancy.sql`).

See `docs/ROADMAP.md` for what comes next.
