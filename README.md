# Rasta

Managed recurring commute subscriptions (hackathon prototype). See `CLAUDE.md` for rules and `docs/` for the PRD.

## Setup
Requires Node 20+.

```
npm install
npm run dev        # server on :4000, web on :5173
```

On first start in demo mode the server creates `apps/server/data/rasta.db`, applies migrations and loads the seed.

## Scripts (repo root)
| Script | What it does |
|---|---|
| `npm run dev` | Start server and web together |
| `npm run build` | Build shared (typecheck), server (tsup), web (vite) |
| `npm run typecheck` | `tsc --noEmit` in every workspace |
| `npm run lint` | ESLint |
| `npm run test` | Vitest (shared state machine, seed, auth, role enforcement, reset) |
| `npm run seed` | Apply migrations, wipe application data, load the deterministic seed (keeps sign-ins) |
| `npm run db:reset` | Delete the database file, migrate, seed: a completely fresh database |
| `npm run db:migrate` | Apply pending migrations only (safe on a database that already has data) |
| `npm run db:generate` | Generate a new Drizzle migration after editing `apps/server/src/db/schema.ts` |

Reset from the UI or API: sign in as the operations admin and use **Reset demo data** on `/ops`, or `POST /api/ops/demo/reset` (ops role, demo mode only).

## Demo sign-in (labelled Demo everywhere it appears)
- Phone + fixed code `123456`. Seeded numbers are listed on `/login` (e.g. `90000 00001` is the operations admin).
- Or use the role switcher on `/login` to sign in as any seeded user. No SMS is sent and no identity is verified.
- Sessions are opaque httpOnly cookies (only a hash is stored). Roles are enforced in backend middleware; parents and adults only see riders they are linked to.

## Environment variables (all optional)
| Variable | Default | Used by |
|---|---|---|
| `PORT` | `4000` | server |
| `WEB_ORIGIN` | `http://localhost:5173` | server (CORS with credentials, Socket.IO, origin check) |
| `DATABASE_PATH` | `apps/server/data/rasta.db` | server |
| `DEMO_MODE` | `true` | server (demo sign-in, role switcher, reset endpoint) |
| `TRIP_JOB` | `on` | server (`off` disables the nightly trip generation job) |
| `TRIP_JOB_CRON` | `30 21 * * *` | server (when the nightly job runs, Asia/Kolkata) |
| `FIXED_CLOCK` | `true` | server (pins "now" to 2026-11-30 06:00 IST for repeatable results) |
| `VITE_API_URL` | `http://localhost:4000` | web |

## Layout
`apps/web` (React; `/login`, `/rider` with `today` and `onboarding`, `/driver`, `/ops`), `apps/server` (Express + Socket.IO; `src/db` schema, migrations in `drizzle/`, seed; `src/auth`; `src/services`), `packages/shared` (roles, trip states, event types, auth schemas).

## Seeded scenario (all fictitious)
Demo "today" is Monday 30 Nov 2026, 06:00 IST (before the first pickup). One neighbourhood, four localities; one school (holiday 3 Dec, exam day 7 Dec, half day 10 Dec); one company with a Nov-Dec roster; 6 drivers (one with a licence that lapsed 29 Nov, one standby); 8 children (two sibling pairs, three pool-approved); 7 employees (day, evening, night, weekly off, leave); completed trips for 24-29 Nov, plus the trips the nightly generator created for 30 Nov to 6 Dec. Facts the generator respects: a pause (Diya, 4 Dec), an approved skip with its credit (Kabir's return, 2 Dec) and an approved leave (Karthik, 4 Dec). The planner comes in a later milestone.

## Rider onboarding
Sign in with any new phone number and the fixed code to get a fresh account, or use **Add another commute** on `/rider/today`. The first screen asks "Who is this commute for?" and runs one of two 6-step paths:
- **School:** about you and your child, home address, guardians and handover rule, schedule, service and price, consent and Demo payment.
- **Work:** about you, home address, employer (list or HR code `BRIGHT26`, Demo), shift pattern, schedule and ride type with an optional safety contact, consent and Demo payment.

Progress is saved on the server after every step, so a reload or a later sign-in resumes where you stopped. Addresses come from seeded places (no live geocoder); a pin outside the pilot ring (2.5 km around the seeded neighbourhood) sends the user to a waitlist. Prices come from `packages/shared/src/pricing-config.ts` (distance band, vehicle, mode, trips a month, and a placeholder tax percentage). Confirming creates the rider, guardians, home place, consents, subscription, a simulated invoice and payment, and opens `/rider/today`. Trip generation comes next, so no trips exist yet; Today shows the plan and a 7-day preview with a reason for every day without a trip.

## Trip generation
`POST /api/ops/generate-trips?date=YYYY-MM-DD&days=7` (operations admin; also a button on `/ops`) creates trip instances for every active subscription for `days` days starting at `date` (default: tomorrow, 7 days, max 14; the date cannot be in the past). A nightly job (node-cron, default 21:30 IST) runs the same generation for the next 7 days, and confirming onboarding generates the first week for that subscription straight away. Safe to run repeatedly.

Rules (one shared function in `packages/shared/src/schedule.ts`, used by generation, the calendar and the previews): weekly pattern, start and end dates, pauses, school/company holidays and closures, exam and half days (the return pickup moves), employee rosters (shifts, weekly offs, roster leave), approved leave and approved skips. A night-shift trip belongs to the date the shift starts; its morning return keeps that service date with `day_offset = 1`. Every excluded date stores its reason in `schedule_exclusions`. Re-running cancels scheduled trips that a rule now removes, reinstates ones the generator cancelled when the rule goes away, and never touches assigned or started trips (they are reported as conflicts).

## Rider Today
`/rider/today` shows the next trip with its status, today's trips, upcoming trips and a month calendar (holiday, exam, half day, skip, pause, leave and off days are marked with an icon and text). **Skip this ride** works until 12 hours before pickup (`skipCutoffHours` in the pricing config): it moves the trip to `skipped`, saves a trip event, records the skip so later generation respects it, and adds a credit to the append-only ledger. After the cut-off the server refuses. Retried skips create no second credit.

## Planner
`POST /api/ops/planner/run?date=YYYY-MM-DD&commit=true|false` (operations admin; screen at `/ops/planner`) plans the scheduled trips for a service date (default: tomorrow, i.e. "tonight's planner"). `commit=false` previews and changes nothing.

1. **Group** trips by destination, direction, vehicle class and pickup window (windows starting within 10 minutes of the first in a cluster go together).
2. **Hard constraints first:** vehicle seats, driver availability (state, overlapping routes, a turnaround gap), document validity checked **on the service date**, approved pools only (siblings of one household may share; everyone else rides alone unless they are in the same approved pool), a maximum ride time per rider (45 min), and pickup windows. Standby drivers are held back and used only as a last resort. A pool that breaks capacity or ride-time limits is split, never squeezed.
3. **Order stops** with nearest-neighbour then 2-opt, using a travel-time function: a cached matrix when one is supplied, otherwise straight-line distance with a speed assumption (**Demo**: no routing service is called).
4. **Score** the eligible drivers: 0.4 continuity + 0.3 proximity + 0.2 reliability + 0.1 capacity fit (weights in `DEFAULT_PLANNER_CONFIG`, `packages/shared/src/planner.ts`; they are normalised). Ties go to the lower driver id, so the same input always gives the same plan.
5. **Commit** (one transaction): route plans and stops, trips set to `assigned` with an `assigned` trip event, notifications to the riders and guardians, a `planner_runs` log with the explanation for every route and the reason for every unassigned trip, and an audit entry. Trips that cannot be planned stay `scheduled`; their riders are told "we're arranging an update", never that a driver is confirmed.

Re-running only looks at trips still `scheduled`, so committed assignments are never overwritten, and drivers on earlier routes for that date stay busy. The pure planner lives in `apps/server/src/modules/planner`; `service.ts` there is the only part that touches the database. Riders see the driver and vehicle (a Demo record) on `/rider/today` once their trip is assigned.

Status: onboarding, trip generation and the planner are done. The driver app, live tracking, dispatch recovery and the rest of the ops console are later milestones.
