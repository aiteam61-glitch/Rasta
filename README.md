# Rasta

Managed recurring commute subscriptions (hackathon prototype). See `CLAUDE.md` for rules and `docs/` for the PRD.

## Setup
**You need:** [Node.js](https://nodejs.org) 20.12 or newer (22 or 24 recommended) and Git. Nothing else: the database is a SQLite file the app creates itself, and there are no accounts or keys to obtain.

```
git clone https://github.com/aiteam61-glitch/Rasta.git
cd Rasta
npm install
npm run dev        # API on http://localhost:4000, web app on http://localhost:5173
```

Open <http://localhost:5173/login>. On first start the server creates `apps/server/data/rasta.db`, applies the migrations and loads the fictitious demo data, so there is nothing else to run. Pick a person in the role switcher (parent, driver, operations) or sign in with a seeded phone number and the fixed demo code `123456`.

**Optional settings.** Every setting has a working default. To change one, copy the template and edit it:

```
cp .env.example .env            # PowerShell: Copy-Item .env.example .env
```

`.env` is read by both the API and the web app, is ignored by git, and never overrides a variable you set in your shell. `.env.example` lists every variable with a comment. There are no real secrets in this repository: the one secret-like default (`QR_SECRET`) is a public demo value, and everything the app shows is fictitious.

**Check it works.** `npm run typecheck`, `npm run lint`, `npm run test` and `npm run build` should all pass on a fresh clone. Tests use their own in-memory database and the pinned demo clock, so they never touch `rasta.db` or your `.env`.

**Start again from scratch.** `npm run db:reset` deletes the database file and rebuilds it from the seed; `npm run seed` reloads the demo data and keeps sign-ins.

**A quick tour (about two minutes).** Sign in as operations and run the planner on `/ops/planner` for the demo date (30 Nov 2026, the date `FIXED_CLOCK` pins), then open `/ops/live` and `/ops/economics`. Sign in as a driver (Ramesh Kumar), press **Start route**, and in a second terminal run `npm run simulate` to stream a simulated position. Sign in as the parent Sunita Rao to follow the ride at `/rider/today`, and open `/demo/sms` to see the simulated handover codes.

**Troubleshooting.** *Port already in use:* set `PORT` (and `WEB_ORIGIN` / `VITE_API_URL` if you moved the web app). *`better-sqlite3` fails to install:* use an LTS Node version, or install your platform's C++ build tools. *Sign-in works but data looks empty:* run `npm run db:reset`.

## Deploy the demo
The whole product (web app, API, live updates) runs as **one Node service on one address**: in production the server also serves the built web app, so there is nothing to wire together and sign-in cookies just work. `render.yaml` describes it for [Render](https://render.com), which has a free plan.

1. Sign in to Render with GitHub and click **New + > Blueprint**.
2. Pick the `aiteam61-glitch/Rasta` repository and click **Apply**. Render reads `render.yaml`, builds (`npm ci --include=dev && npm run build`) and starts the service (`npm run start -w @rasta/server`). The first build takes about 5 minutes.
3. Open the address Render shows (like `https://rasta-demo.onrender.com`). You land on the login screen: pick anyone in the role switcher.

What to know about the free plan: the service **sleeps after about 15 minutes without visitors** (the next visit takes up to a minute to wake it), and its disk is **wiped on every restart or redeploy**. That is fine here: the demo database rebuilds itself from the seed on first start, and "today" is pinned to 30 Nov 2026 so the story always makes sense. The seeded data is fictitious, demo sign-in and the Demo SMS panel at `/demo/sms` are deliberately switched on, and anyone with the link can use the role switcher, including the operations role. Do not put real people's data in a demo deployment. Set `DEMO_MODE=false` to switch the shortcuts off (then there is no way to sign in, because real phone sign-in is not built).

Run the production build on your own machine: `npm run build`, then `npm run start -w @rasta/server` and open <http://localhost:4000>.

## Scripts (repo root)
| Script | What it does |
|---|---|
| `npm run dev` | Start server and web together |
| `npm run build` | Build shared (typecheck), server (tsup), web (vite) |
| `npm run typecheck` | `tsc --noEmit` in every workspace |
| `npm run lint` | ESLint |
| `npm run simulate` | Driver simulator: signs in as a driver and streams a location every 3 s along a route's cached waypoints. Options after `--`, e.g. `npm run simulate -- --auto`. |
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
The same list, with comments, is in `.env.example`. Read from the environment, or from `.env` in the repository root.

| Variable | Default | Used by |
|---|---|---|
| `PORT` | `4000` | server |
| `WEB_ORIGIN` | `http://localhost:5173` | server (CORS with credentials, Socket.IO, origin check) |
| `DATABASE_PATH` | `data/rasta.db` (relative to `apps/server`) | server |
| `MIGRATIONS_FOLDER` | `drizzle` (relative to `apps/server`) | server |
| `DEMO_MODE` | `true` | server (demo sign-in, role switcher, reset endpoint, Demo SMS panel) |
| `FIXED_CLOCK` | `true` | server (pins "now" to 2026-11-30 06:00 IST for repeatable results) |
| `TRIP_JOB` | `on` | server (`off` disables the nightly trip generation job) |
| `TRIP_JOB_CRON` | `30 21 * * *` | server (when the nightly job runs, Asia/Kolkata) |
| `QR_SECRET` | `rasta-demo-qr-secret` (public demo value) | server (signs the QR codes on children's ID cards) |
| `NODE_ENV` | unset | server (`production` makes the session cookie secure) |
| `API_URL` | `http://localhost:4000` | driver simulator |
| `VITE_API_URL` | `http://localhost:4000` | web (public: never put a secret in a `VITE_` variable) |

## Layout
`apps/web` (React; `/login`, `/rider` with `today` and `onboarding`, `/driver`, `/ops`), `apps/server` (Express + Socket.IO; `src/db` schema, migrations in `drizzle/`, seed; `src/auth`; `src/services`), `packages/shared` (roles, trip states, event types, auth schemas).

## Seeded scenario (all fictitious)
Demo "today" is Monday 30 Nov 2026, 06:00 IST (before the first pickup). One neighbourhood, four localities; one school (holiday 3 Dec, exam day 7 Dec, half day 10 Dec); one company with a Nov-Dec roster; 6 drivers (one with a licence that lapsed 29 Nov, one standby); 8 children (two sibling pairs, three pool-approved); 7 employees (day, evening, night, weekly off, leave); completed trips for 24-29 Nov, plus the trips the nightly generator created for 30 Nov to 6 Dec. Facts the generator respects: a pause (Diya, 4 Dec), an approved skip with its credit (Kabir's return, 2 Dec) and an approved leave (Karthik, 4 Dec).

## Rider onboarding
Sign in with any new phone number and the fixed code to get a fresh account, or use **Add another commute** on `/rider/today`. The first screen asks "Who is this commute for?" and runs one of two 6-step paths:
- **School:** about you and your child, home address, guardians and handover rule, schedule, service and price, consent and Demo payment.
- **Work:** about you, home address, employer (list or HR code `BRIGHT26`, Demo), shift pattern, schedule and ride type with an optional safety contact, consent and Demo payment.

Progress is saved on the server after every step, so a reload or a later sign-in resumes where you stopped. Addresses come from seeded places (no live geocoder); a pin outside the pilot ring (2.5 km around the seeded neighbourhood) sends the user to a waitlist. Prices come from `packages/shared/src/pricing-config.ts` (distance band, vehicle, mode, trips a month, and a placeholder tax percentage). Confirming creates the rider, guardians, home place, consents, subscription, a simulated invoice and payment, and opens `/rider/today`. Trips are created by the nightly generator, and Today shows the plan, the next trips and a 7-day preview with a reason for every day without a trip.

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

## Driver app, trip state machine and live tracking
**State machine.** Every trip change goes through `apps/server/src/modules/trips/state-machine.ts`, which maps a driver action to the next state and the event to record, and double-checks it against the PRD section 9 table. Each change is saved as an immutable `trip_events` row with the actor, a real timestamp and the location (what the app sent, else the last position heard within 60 s). Every driver write carries an **idempotency key**: the same key never records an action twice, a replay returns the first result, a key reused for a different action is refused, and keys are scoped to the driver.

**`/driver`** (mobile-first, high contrast, dark mode, buttons 56 px or taller): today's route with the next-stop card pinned on top, one big action (**Start route**, **Arrived**, **Mark <name> boarded**, **Dropped**), a no-show action (with a confirm), and **Can't do this trip** with reasons. Riders are shown by first name only. "Can't do this trip" withdraws the assignment (`assigned` → `reassigned`) or sends started trips to `exception`; it is refused while riders are in transit. Riders are told "we're arranging an update", never that a replacement exists, until dispatch recovery (below) confirms one. A route can be started on the day it runs; one route at a time per driver. `in_transit` follows automatically once the last pickup is resolved. Hand-over by guardian code is enforced at home drop-offs (see Child handover below).

**Live location.** The driver client sends `driver:location` over Socket.IO (the app can share the device's GPS; the simulator sends simulated positions). The server checks the message shape, that the sender is a driver with a route under way (location is accepted **only while a route is active** and the latest position is deleted when it ends), that the reading is recent, and that it is not an impossible jump (over 120 km/h from the last one). It stores the latest position (`driver_positions`) plus a ping history, and within **100 m** of the next stop asks the driver to confirm arrival; GPS alone never changes a trip's state. A position not heard from for **20 s** is **stale**: riders and ops are told once, and the rider's screen shows "Location last updated at…" instead of a live marker.

**Who hears what.** Sockets need the signed-in session. A parent or guardian joins one room per linked child, a driver their own room, ops the `ops` room. A rider's message names only that rider's own trip, even on a shared vehicle. Positions are Demo data when simulated and labelled so.

**Simulator.** `npm run simulate` signs in as a seeded driver (default `usr_drv_1`), finds the route under way, and drives its cached waypoints at 3 s intervals, holding at each stop until the driver has finished there. By default start the route in `/driver` and press the buttons yourself; `--auto` also starts the route and presses Arrived, Boarded and Dropped through the driver API. It only calls the driver API and socket: it never writes to a rider screen. Waypoints are straight segments through the stops (Demo: no routing service).

Demo walkthrough: reset, `/ops/planner` → run the planner for today's date, sign in as a driver (e.g. Ramesh Kumar) → **Start route**, `npm run simulate`, press **Arrived** when the prompt appears; sign in as the parent (Sunita Rao) to see the live line.

## Live trip, SOS and notifications
**`/rider/trip/:id`** is the rider's live view: a full-width OpenStreetMap with this rider's own pickup and drop-off and a vehicle marker that glides between the server's 3-second updates (it jumps instead if the device asks for reduced motion). A bottom sheet shows the ETA, the driver card, a progress timeline (**Driver left home, Boarded, On the way, Arrived**, built from the trip's saved events), a **Call driver** link and the SOS control. On short screens the sheet starts collapsed so the map stays visible; one tap opens it. The ETA follows the *rest of the route*: through every stop not yet finished (another child's pickup comes first) plus 2 minutes at each, using straight lines at an assumed speed (Demo: no routing service). When nothing has arrived for 20 seconds the screen says **"Last updated 28 seconds ago"**, shows the time, and draws the marker as "Last known". A parent or guardian can open only their own child's trip: anyone else gets a 404 that looks the same as a trip that does not exist.

**Driver card.** Initials in an avatar labelled "Photo placeholder" (there are no real photos), the vehicle type and number, and a badge: **Documents approved** only when the driver is approved and every required driver and vehicle document is on file and in date for the ride's date, otherwise **Documents need attention**. It is always labelled Demo: these are seeded records, not a background check. The driver's phone number (fictitious) is shared only while the ride is confirmed or under way.

**SOS.** Press and hold for 2 seconds (finger, mouse, or Space/Enter held); letting go early cancels. It is available only while the ride is under way. `POST /api/rider/trips/:id/sos` saves an `sos` trip event (who raised it, where the vehicle was), writes an audit entry, creates a **high-priority** notification for every ops admin, sends the riders and guardians a confirmation, and pushes `ops:sos` to the ops room. Retries with the same key, or a second press within 2 minutes, return the first alert instead of making a new one. Operations sees it in "Alerts needing attention" on `/ops` and can acknowledge it. **Demo: nothing outside the app is contacted**, and the wording says so.

**Notifications.** One pipeline (`modules/notifications/pipeline.ts`) turns every trip event the rider cares about into a plain-language notification for the account that pays and each guardian with an account, and for nobody else: "Aarav boarded at 7:42 am.", "Driver has arrived", "Trip completed", "We're arranging an update… Nothing is confirmed yet." The planner, driver actions, skips and the trip generator all use it. The same event never notifies the same person twice (a retried driver action creates nothing new). Notifications are saved first, then pushed live as `notification:new` to the recipient's own room, only after the request has succeeded. Each user has `/rider/alerts` (the in-app feed, with an unread count in the header; ops sees alerts on `/ops`), and a **Turn on browser alerts** button shows each new notification as a browser notification. These appear only while a Rasta tab is open: there is no service worker or push server yet.

To try it: reset, run the planner for today, start Ramesh Kumar's route in `/driver`, run `npm run simulate`, then sign in as Sunita Rao and open Alerts, and **Open live map** on Today.

## Dispatch recovery and /ops/live
**What happens when a driver can't do a route.** The driver's "Can't do this trip" (or operations pressing **Simulate driver cancellation**, which uses exactly the same path with operations recorded as the actor) withdraws the assignment and records an **incident**. Dispatch recovery then runs straight away, in the PRD 8.4 order:
1. **The standby driver.** 2. **The nearest eligible driver with seats** (least driving to the first pickup; ties go to the more reliable driver). 3. **A simulated partner-fleet offer, or an explicit unresolved exception.** The partner step never confirms anything: it is shown as an offer that operations has to book.

Each candidate is run through the planner's own hard checks for just the affected riders: driver approved and documents valid on the service date, vehicle active and documented, enough seats, every pickup inside its window, ride-time limit, no clash with the driver's other routes, pool approvals, and a limit on how far they must drive to the first pickup. A larger vehicle may stand in for a smaller one that was booked (a car for an auto), never the other way round. **Only the affected route is rebuilt**: other routes and trips are untouched (tests compare them before and after). The new route, the trip moves (`reassigned`/`exception` → `assigned`), the events and the incident log are saved in one transaction.

When a replacement is confirmed, the riders and guardians are told who the new driver is, the vehicle and the expected pickup. When none is, they are told "Your ride is at risk… Nothing is confirmed yet" (once per incident, however many retries), operations gets a high-priority alert, and the incident stays in the exception queue as **Unresolved: service at risk** until someone closes it with an outcome (alternative time, credit, refund, partner fleet, other) and a note. A rider who is already on board cannot be helped by a new pickup: they are marked "needs attention" for a person to arrange a safe transfer, and the incident stays unresolved.

**`/ops/live`** (operations only): a map of today's routes with a vehicle marker for each one under way (faded and labelled "last known" after 20 s of silence; Demo/Simulated labels throughout), a routes table with a per-route **Simulate cancellation**, the **exception queue** (unresolved first, always shown in full), each incident's affected riders, every candidate dispatch considered with a plain-language reason, the checks re-run on the rebuilt route, and the next step for operations. **Simulate driver cancellation** takes a route, a reason, and what the simulated partner fleet should answer. **Open incident** records any other disruption (optionally against a route). **Find replacement again** re-runs recovery for an unresolved incident (for example when a driver becomes free). **Close incident** needs an outcome and a note.

API (operations only): `GET /api/ops/live`, `POST /api/ops/dispatch/simulate-cancellation`, `POST /api/ops/incidents`, `POST /api/ops/incidents/:id/recover`, `POST /api/ops/incidents/:id/close`. Live updates reach the ops room as `ops:incident`; riders get `trip:state` for their own trips only.

Demo walkthrough: reset, plan today's routes in `/ops/planner`, open `/ops/live`, start a driver's route (and `npm run simulate`) to see a vehicle, then **Simulate driver cancellation** on another route: the standby takes it. Make drivers unavailable (or choose "partner fleet unable to help") and cancel again to see the unresolved case.

## Child handover without a phone
**Guardians and the rule (`/rider/children`).** For each child the parent who set them up sees the guardians in call order (priority), with photo and phone (a guardian may have no phone), and can add, edit, reorder and remove them, and choose the handover rule: **code required**, **code or photo check**, or **self-drop** (only for children aged 12 or over, and only after the parent opts in, which is recorded as a consent and revoked if they switch away). A guardian with their own account can see the child but not change who may collect them. Each child has an **ID card** with a signed QR code (printable).

**Boarding.** The driver taps the child's name, or scans/pastes the QR from the ID card into the box in the driver app (`POST /api/driver/routes/:id/scan`). The code is signed, so an invented or altered one is refused; it does exactly what the tap does and records `boardedBy: "qr"`.

**Home drop-off.** About 5 minutes before a child's home (from the live position, or on arrival if the vehicle was not tracked), the server creates a **4-digit one-time code for each authorised guardian who has a phone** and sends it to the **Demo SMS panel at `/demo/sms`** (a simulated inbox, only in demo mode, nothing goes to a real phone). A code is for that child and that trip only, is stored as a salted hash, **expires 30 minutes after arrival**, and the handover **locks after three wrong attempts**, alerting the parent and operations (and opening a handover incident in `/ops/live`). Every attempt is logged (never the value entered). The driver enters the code, sees the **receiver's name and photo**, and only then can mark the child dropped: **the server refuses the drop** without a verified handover, whatever the app sends. Under "code or photo" the driver may instead pick the guardian whose photo matches the person at the door. A guardian without a phone has a **receiver card** (`/rider/children/:id/guardians/:gid/card`, printable) with their photo, name and a **fixed PIN**; the PIN is shown once when it is created and stored only as a hash, and a new PIN retires the old card. Self-drop children need no code and the family is told they went home under the self-drop rule.

**Nobody home.** The driver taps "Nobody came to the door": a 5-minute wait starts. After it the app creates **call-guardian tasks in priority order** (guardians with phones), the driver marks each "no answer" or "reached", and if everyone is tried without reaching anyone (or the driver asks, or 10 minutes pass after the tasks appear), **operations is alerted** and an incident opens. A background sweep applies the same rules without anyone pressing a button. Throughout, the child is not released. Operations can **reissue codes** (with a reason) after checking who is at the door; it never verifies anyone itself.

Demo data: Vihaan Shetty uses code-or-photo; Reyansh Pillai is self-drop (opted in); Myra Iyer's grandmother Parvathi has no phone and the PIN **2468**; everyone else needs a code. Simulated: the SMS, the photos (drawn initials unless uploaded), the ID card and the verification. None of it is a real identity check.

## Billing and route economics
**Billing (`/rider/billing`).** For each plan the payer sees the **next invoice** as a preview: plan price, the **tax line**, **credits** and the **total**, plus earlier invoices, the credit ledger and the price list behind the numbers. Credits come off the price first and tax is worked out on what is left; a credit bigger than the price carries to the next invoice, and a credit is never applied twice. **Credits come from skips made before the cut-off** (12 hours before pickup): a later skip is refused and earns nothing. Payments are **simulated and labelled Demo**: pay with a chosen provider answer of *succeeds* (paid), *fails* (failed, can retry) or *stays pending* (blocks a second attempt until the provider confirms or declines). The charge always matches what is shown, a retried request with the same key creates no second payment, and only the payer can pay. Operations can **edit the tax rate and label** (applies to invoices issued afterwards, never to ones already issued), and **generate a month's invoices** (once per plan, safe to repeat). API: `GET /api/rider/billing`, `GET /api/rider/billing/preview`, `POST /api/rider/invoices/:id/pay`, `POST /api/rider/payments/:id/resolve`, `PUT /api/ops/billing/config`, `POST /api/ops/billing/generate`.

**`/ops/economics`** (operations only): for each route on a date, **riders, seats, revenue, driver payout, operations cost, contribution, margin and break-even riders** (plus the riders needed to reach the required margin), with a status in words and an icon (meets the margin, below it, loses money). Every figure comes from **editable assumptions labelled Illustrative** (driver pay per run and per km, vehicle cost, fuel, empty kilometres, support, fixed overhead, payment fees, expected credits, standby overhead, required margin); change one and every route and waitlist area recalculates, and a reset restores the defaults. A route's revenue is its riders' monthly prices split across the two directions. Below the routes, the **waitlist areas**: people who asked for a route we don't run, grouped by area, each with the riders a new route there needs to open. The seeded **Greenfield Layout** has 3 waiting against a threshold of 4 ("just below the threshold: 1 more rider would reach it"), listed in the order they will be considered, with a note that waiting is not a seat and not a start date. A card for billing configuration and invoice generation sits at the bottom. All numbers are fictional and not validated business performance.

Decisions behind these choices are in `docs/DECISIONS.md`.

Status: onboarding, trip generation, the planner, the driver app, the trip state machine, live tracking, the rider live trip view, SOS, notifications, dispatch recovery, the live ops console, child handover, billing (invoice preview, credits, simulated payments) and route economics with the waitlist are done. Remaining: the rest of the ops console (driver and fleet records, audit history screens) and school/employer partner portals.
