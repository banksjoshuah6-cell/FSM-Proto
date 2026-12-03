# Brazely

Field service management and financial intelligence for commercial equipment: dispatch your technicians from a schedule board, give them the job on their phone, and catch overpriced repair quotes, recover missed warranties, and plan replacements across every site.

This is the production codebase. It replaces the clickable beta in `C:\Users\Banks\brazely`.

## Run it on your computer

You need Node.js 20.9 or newer. You don't need a database: without one, Brazely runs a built-in PostgreSQL that stores its data in `.data/pglite`.

```bash
npm install
npm run dev
```

Open http://localhost:3000 and create an account. That sets up your company workspace with you as the owner.

To see the app with realistic data, go to **Settings → Sample data → Load sample data** while the workspace is still empty. You can also stop the app and run `npm run db:seed`, which creates a separate sample company. It prints the sign-in when it finishes.

## What's in this release

| Area | What it does |
|---|---|
| Sign-in and teams | Email and password accounts. Each customer company gets its own separate workspace. Roles are Owner, Admin, Manager, Viewer, and Technician. |
| Customers and sites | The companies you perform work for, each with its own sites and the equipment at them. Site names only have to be unique within one customer, so two customers can both have a "Main Street". A site with no customer is one you own yourself, which is how every site behaved before this release. |
| Technicians and trades | Who can be scheduled, the hours they work, how much of the day is bookable, and which trades they are qualified in. A technician linked to an account can use the field app. |
| Work orders | One customer problem, with one or more visits to deal with it. A return trip for parts is a second visit on the same work order. Numbers are allocated in sequence from WO-1001. The status is always rolled up from the visits, never typed in. |
| Schedule board | Technicians down the side, time across the top. Drag a card to move it, drag its right edge to change how long it takes, or nudge it with the arrow keys. Double-booking is allowed, because dispatchers do it deliberately, and overlapping jobs stack rather than hide. A week view shows seven days with how booked each one is. Everything also works from the job panel with JavaScript switched off. |
| Technician app | An installable phone app at `/field`. Put a job on today's board and it is on the technician's phone — there is no send step. Tomorrow's work stays off it until that morning, because dispatch rearranges future days constantly and none of that churn is a technician's problem. A job stays on the queue until it is completed: one left unfinished from an earlier day carries over rather than falling off the edge at midnight. The board says, on each job, whether the technician can see it yet. |
| Job thread | One timeline per work order: what everyone working it has said, interleaved with what actually happened — arrived on site, parts used, deficiency raised, job parked and why, sales order raised. Someone picking a job up reads one thing and knows where it stands. Comments are attributed and timestamped, and the author's name is copied at the time so the record still says who agreed to what after an account is removed. |
| Who can read a comment | Each comment is office-only, shared with the technician, or shared with everyone including the customer — and the office can change that after the fact. One ordered setting rather than three switches, because "the customer can read it but the technician cannot" is not a state anyone wants. Technicians can post to the thread from the job screen; their comments go to the office and are never customer-visible, which is not their call to make. What *happened* to a job is never hidden from anyone who can open it. |
| Parking a job | Dispatch can put a job on hold — waiting on parts, on the customer, on access, or to be rebooked — which takes it off the technician's queue without closing it. The visit keeps its technician, its date and its status, and any time already logged against it still counts; it simply stops nagging somebody who can't act on it. It stays on the board, hatched and marked HELD, and goes straight back on the queue when released. Deliberately not a status: whether a technician can see a job and what stage the work is at are different questions. |
| Recording the work | Accept, travel, arrive, complete. A travel/work/break clock where only one runs at a time, plus a way to add time somebody forgot to log. Notes, internal or customer-visible. A write-up of what was done. |
| Parts off the van | Technicians search the price book and log what they used, or type in anything that isn't in it. Nothing is priced in the field. |
| Deficiencies | Something a technician found but isn't fixing today, with severity, what it will take, and a rough cost. It queues for the office, who quote it or raise a work order — never both automatically, because a backlog of work nobody has agreed to pay for is worse than a list someone reads. |
| Sales orders | Parts, labour and travel from every visit on a work order, priced from the price book and the customer's rate, for the office to check and charge. Anything off the price book arrives flagged rather than quietly unbilled, and a price the office corrects survives a rebuild. |
| Assets | Equipment registry with sites, install dates, costs, and replacement estimates. Warranty terms are tracked by component. |
| Health score | A 0–100 score per asset, based on warranty status, age against useful life, open quotes, and repair spend against replacement cost. Each score explains its reasons. |
| Repair or replace | On each asset, compares repair spend plus open quotes with replacement cost. |
| Quote audit | Checks every quote line against the price book. Flags lines above the fair price, including labor billed beyond typical hours for the job. Quotes can be approved, declined, or challenged (Brazely drafts the message to the vendor), and a revised price can be logged. |
| Warranty checks | Flags a quote or invoice when an active warranty term covers the work described. Tracks claims through to recovery. |
| Savings ledger | Negotiated savings and warranty recoveries are logged automatically. Other savings can be logged by hand. Shows return on investment once the subscription cost is set in Settings. |
| Capital planning | Replacement exposure split into critical, recommended, and deferrable. Includes a multi-year roadmap and a "what if we cut the budget" deferral plan. |
| Price book | The fair price ranges that quotes are checked against: per item, per hour, per trip, or per job. |
| Import | Upload CSV or Excel files for assets, quotes and invoices, and the price book. Templates are on the Import page. Re-imports update existing records instead of duplicating them. |
| Audit log | Every approval, payment, change, and import, with who did it. |

Not yet: the technician app needs a connection. Every write goes straight to the office, so a basement or a walk-in cooler will stop it — the offline queue is the next piece of work, and the write path was built for it (see below). Photos and a customer signature are not captured yet either. Also still to come: van stock levels, preventive maintenance agreements with recurring visits, turning a ready sales order into an invoice, messaging, vendor scorecards, contracts, documents, and live ServiceTrade or NetSuite connections.

## Everyday commands

| Command | What it does |
|---|---|
| `npm run dev` | Runs the app locally with live reload |
| `npm test` | Runs the business-rule tests (health, quote audit, warranty, capital) |
| `npm run test:e2e` | With the app running, clicks through it in Chrome like a new customer (31 checks) |
| `npm run typecheck` | Checks the TypeScript types |
| `npm run lint` | Checks code style |
| `npm run build` then `npm start` | Builds and runs the production version |
| `npm run db:generate` | Creates a migration after you change `src/db/schema.ts` |
| `npm run db:seed` | Creates the sample company. Stop the app first. |
| `npm run db:user` | Creates a sign-in. `-- --email a@b.co --password '...' --role manager` |
| `npm run db:preflight` | Lists rows that point at another company's data. Run before upgrading an existing database. |

## Going live

1. **Get a PostgreSQL database, version 15 or newer.** Any managed provider works, for example Neon, Supabase, Azure Database for PostgreSQL, or AWS RDS. Set `DATABASE_URL` to its connection string, ending in `?sslmode=verify-full`. The app creates its tables on first start.

   `verify-full`, not `require`. The driver currently treats them the same, and warns about `require` because in pg 9 it will stop verifying the certificate at all — so the warning is telling you that a connection which is encrypted and authenticated today becomes merely encrypted after a routine dependency bump. `verify-full` is what you already have, written down. Nothing else is needed for a provider whose certificate comes from a public CA.

   15 is a hard floor, not a recommendation. Tenant isolation is enforced by composite foreign keys — `(organization_id, customer_id) REFERENCES customers (organization_id, id)` — so that one company's row can never point at another company's, whatever a query forgets to filter on. Twenty-two of those keys use `ON DELETE SET NULL (column_list)`, which arrived in PostgreSQL 15. On an older server the migration fails outright, which is the right outcome: the alternative would be running without the constraint that keeps two customers' data apart.
2. **Host the app.** It's a standard Next.js app, so it runs on Vercel, Azure App Service, Render, Railway, or any server with Node.js. Run `npm run build`, then `npm start`.

   A production start with no `DATABASE_URL` stops with an error instead of falling back to the built-in database. That fallback is fine on a laptop and a trap on a server: it works, and then the host replaces the machine and takes every customer, job and invoice with it. If you do want a throwaway demo on the built-in database, set `ALLOW_EMBEDDED_DB=true` and accept that the data goes away.
3. **Leave `ALLOW_SIGNUP` unset.** Public sign-up is closed in production by default, so strangers can't create workspaces; your own first account can still self-register. Admins add everyone else in **Settings → Team**. Set it to `true` only if you actually want open sign-up.
4. **Use HTTPS.** Session cookies are secure-only in production.
5. **Point the host's health check at `/api/health`.** It returns `200` with `{"status":"ok"}` once it has run `select 1` against the database, and `503` when it can't, so an instance that is listening but has lost PostgreSQL is taken out of the pool instead of serving errors. It needs no session, reveals nothing about the failure — the reason goes to the server log — and the first poll after a deploy may be the one that applies migrations, so allow it a retry or two before it goes green.

All settings are listed in `.env.example`.

Don't use the built-in database for a live, multi-user deployment. It's single-process and stored on one machine's disk.

## How the code is organized

```
src/
  app/(auth)/          sign-in and sign-up pages
  app/(app)/           the office app: one folder per page, with its Server Actions in actions.ts
  components/          shared UI
  db/schema.ts         database tables (the source of truth; migrations are generated from it)
  db/index.ts          database connection (PostgreSQL via DATABASE_URL, or the built-in one)
  lib/domain/          business rules as plain functions, with tests in domain.test.ts and fsm.test.ts
  lib/domain/roles.ts  what each role may change, and which app it may open
  lib/dal.ts           who's signed in, role checks, audit logging
  lib/queries.ts       read queries, always scoped to the signed-in user's company
  lib/fsm/             read queries for customers, sites, and field service work
  lib/import/          spreadsheet parsing and importers
  lib/demo-data.ts     the sample portfolio
drizzle/               SQL migrations, applied automatically on start
```

Rules the code follows:

- Every Server Action starts with `authorize(role)`, and every query filters on the signed-in user's company. Hiding a button is never the only protection.
- Money is stored as whole cents and dates as `YYYY-MM-DD`.
- Business rules live in `src/lib/domain` so they can be tested without a database or browser.
- **Everything a technician records goes through one endpoint**, `POST /api/field/sync` (`src/app/api/field/sync/route.ts`), not a Server Action. Server Actions are addressed by a build-specific id that rotates, so a write queued on a phone running a two-week-old cached build would have nowhere to go, and they cannot be called from a service worker — which is where the offline queue will drain from. Two rules make retrying safe:
  - Every write carries a UUID the *device* generated. The server records it in `sync_mutations` before applying anything, so a retry after a dropped connection finds the ledger row and returns the original result instead of doing the work twice.
  - A well-formed batch always returns 200, with per-item outcomes in `results`. A non-200 means "the office never saw this, send it again". If a validation failure came back as a 400 the client could not tell a transient problem from one that will never succeed, and would either lose work or retry forever.
- Two separate checks guard access, because they are genuinely independent (see `src/lib/domain/roles.ts`):
  - **Rank** — how much a role may change, checked with `can(ctx, "manager")` and enforced by `authorize()`.
  - **Surface** — which app a role may open at all. `requireOfficeUser()` in `app/(app)/layout.tsx` is the one gate for every office page. Route Handlers never run a layout, so each one calls `requireSurface("office")` itself.

This project uses Next.js 16, which differs from older versions in several places. The matching documentation is in `node_modules/next/dist/docs/`, and `AGENTS.md` points coding assistants to it.
