# Rasta

Hackathon prototype (3-day build). Source of truth: `docs/Commute_Subscription_Platform_PRD_v4_Gap_Closed.docx` (v2 base + v3 UI/UX + v4 gap-closure, all in one file). Read it before building. Do not invent scope; if something is not in the PRD, record it as a decision in `docs/DECISIONS.md` first.

## Product summary
1. Rasta is a managed, recurring commute subscription, not an on-demand ride-hailing app.
2. Riders (parents for school children, working adults for shifts) subscribe once to a route, days and pickup window.
3. The platform generates date-specific trip instances from subscriptions, school calendars, rosters, leave and skips.
4. A planner groups compatible trips (direction, time window, class, approved pooling) into routes. Hard constraints (capacity, eligibility, windows, detour) are checked before any scoring.
5. It assigns an eligible driver and vehicle and stores an explanation for every assignment and every unassigned trip.
6. Drivers run the route in a mobile-first app: start, arrived, boarded, no-show, dropped off, cancel with reason.
7. Riders see planned driver/vehicle, live (simulated) map, ETA and event alerts. Child drop-off needs an authorised-guardian handover step.
8. If a driver cancels, dispatch tries standby, then nearest eligible driver, then escalates to ops. It never claims a backup exists unless one is confirmed.
9. Operations console: live trips, planner runs, exception queue, driver/fleet, route economics, audit history.
10. Roles: parent, adult rider, driver, school admin, HR admin, ops admin. Access is tenant- and relationship-scoped.

P0 (must work end to end): demo login/role switch, onboarding, subscription + capacity check, trip generation, driver/vehicle records, planner, driver workflow, simulated GPS, rider tracking, alerts, cancellation + backup dispatch, ops console, credit ledger, audit. P1/P2 per PRD sections 5 and 34. Cut order per section 15.1.

## Stack
- `apps/web`: React + Vite + TypeScript + Tailwind. Mobile-first for rider/driver, desktop-first for ops.
- `apps/server`: Node + Express + TypeScript, modular monolith (modules listed in PRD 11.2).
- Database: SQLite via Drizzle ORM (migrations checked in). Chosen over the PRD's preferred Postgres for speed; keep schema portable.
- Realtime: Socket.IO (server broadcasts only authorised updates).
- Maps: Leaflet + OpenStreetMap, seeded coordinates and cached polylines/travel-time matrix. The core demo must not depend on a public routing endpoint.
- `packages/shared`: shared TypeScript types, zod schemas, enums (trip states, event types, roles).
- Validation: zod on every write. Jobs: node-cron plus a manual "Run planner" trigger.

## Rules
1. Read the PRD before building. Do not invent scope.
2. Build schema and seed data before polishing screens.
3. TypeScript types plus server-side zod validation on every write endpoint and socket message.
4. Validate every trip state change on the server against the PRD section 9 state machine, and persist it as an immutable `TripEvent` (actor, timestamp).
5. Idempotency keys / event IDs for all driver actions and retries; duplicates must not create duplicate events or notifications.
6. Role and tenant checks live in backend services, not only frontend route guards. Test cross-parent, cross-school, cross-employer denial.
7. No fake buttons, hard-coded screen state or disconnected mock flows. Every critical control performs a real persisted state change.
8. Keep a deterministic demo mode: fixed seed, fixed clock option, repeatable planner output.
9. Run typecheck, lint and build after each milestone; fix errors before continuing.
10. Planner: hard constraints first, then score. Preview before commit; re-running must not overwrite committed or locked assignments. Overrides need a reason and are audited.
11. Money and entitlements: append-only credit ledger, no overwritten balances. Capacity reservation must be atomic (no overselling).
12. The driver simulator is a client: it posts location/events to the backend through the same API as a real driver app and never edits rider screens directly.
13. Use plain-language status text with an icon, never colour alone. 44px minimum tap targets. Show stale GPS as "Location last updated at...".
14. All data is fictitious. Collect location only during active trips. Never log OTPs or secrets.

## Demo labelling (visible "Demo" label required)
Anything simulated must show a visible "Demo" or "Simulated" badge in the UI: GPS and driver movement, payments and invoice status, SMS/WhatsApp/OTP, driver/vehicle/guardian verification badges, SOS, seeded metrics and route economics. Never imply real verification, safety assurance or emergency response.

## Folder structure
```
Rasta/
  CLAUDE.md
  README.md                 env vars, setup, seed, demo walkthrough
  docs/                     PRD, mockups, DECISIONS.md
  apps/
    web/                    React app (rider, driver, ops, partner route groups)
    server/
      src/modules/          identity-and-access, riders-and-guardians, organisations-and-calendars,
                            subscriptions-and-pricing, schedule-and-trip-generation, planner-and-routing,
                            dispatch-and-fleet, trip-events-and-tracking, notifications,
                            billing-and-credits, operations-and-audit
      src/db/               Drizzle schema, migrations, seed
      src/simulator/        driver GPS/event simulator
  packages/
    shared/                 types, zod schemas, enums
```

## Commands (run from repo root, npm workspaces)
| Command | Purpose |
|---|---|
| `npm run dev` | Start server and web together |
| `npm run build` | Build shared, server, web |
| `npm run typecheck` | `tsc --noEmit` across all workspaces |
| `npm run lint` | ESLint across all workspaces |
| `npm run seed` | Reset DB and load deterministic demo data |
| `npm run simulate` | Run the driver simulator against the running server |
| `npm run test` | Unit and integration tests (state machine, planner, access control, idempotency) |

## Definition of done
The seeded scenario runs end to end with no manual database edits: seed, parent subscribes and sees tomorrow's trip, ops runs planner and sees rationale, driver starts and boards, simulator streams GPS, parent sees live state and alerts, driver cancels, backup dispatch (or visible no-backup escalation) notifies riders, ops sees economics and exceptions. Reset and replay works repeatedly. Typecheck, lint, build and tests pass, and all simulated features are labelled Demo.
