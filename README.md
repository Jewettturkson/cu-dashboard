# CU Dashboard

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
| `/bankers` | Admin | Create and deactivate field officers and their logins. |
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
