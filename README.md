# Rasta

Managed recurring commute subscriptions (hackathon prototype). See `CLAUDE.md` for rules and `docs/` for the PRD.

## Setup
Requires Node 20+.

```
npm install
npm run dev        # server on :4000, web on :5173
```

## Scripts (repo root)
| Script | What it does |
|---|---|
| `npm run dev` | Start server and web together |
| `npm run build` | Build shared (typecheck), server (tsup), web (vite) |
| `npm run typecheck` | `tsc --noEmit` in every workspace |
| `npm run lint` | ESLint |
| `npm run test` | Vitest |
| `npm run seed` | Not implemented yet (needs the schema milestone); exits non-zero |

## Environment variables (all optional)
| Variable | Default | Used by |
|---|---|---|
| `PORT` | `4000` | server |
| `WEB_ORIGIN` | `http://localhost:5173` | server (CORS and Socket.IO) |
| `VITE_API_URL` | `http://localhost:4000` | web |

## Layout
`apps/web` (React, routes `/login`, `/rider`, `/driver`, `/ops`), `apps/server` (Express + Socket.IO, `/health`), `packages/shared` (roles, trip states, event types).

Status: scaffold only. Sign-in, schema, seed data and all product flows are later milestones.
