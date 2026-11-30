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
| `FIXED_CLOCK` | `true` | server (pins "now" to 2026-11-30 09:00 IST for repeatable results) |
| `VITE_API_URL` | `http://localhost:4000` | web |

## Layout
`apps/web` (React; `/login`, `/rider`, `/driver`, `/ops`), `apps/server` (Express + Socket.IO; `src/db` schema, migrations in `drizzle/`, seed; `src/auth`; `src/services`), `packages/shared` (roles, trip states, event types, auth schemas).

## Seeded scenario (all fictitious)
Demo "today" is Monday 30 Nov 2026. One neighbourhood, four localities; one school (holiday 3 Dec, exam day 7 Dec, half day 10 Dec); one company with a Nov-Dec roster; 6 drivers (one with a licence that lapsed 29 Nov, one standby); 8 children (two sibling pairs, three pool-approved); 7 employees (day, evening, night, weekly off, leave); completed trips for 24-29 Nov. Trip generation and the planner come in later milestones.

Status: foundation only. Schema, seed and demo sign-in are done; product flows are later milestones.
