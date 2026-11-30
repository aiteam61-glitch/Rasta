# Decisions

Choices made where the PRD is silent or leaves room. Each is something to confirm or reverse; none is a product commitment.

## Trip lifecycle and events
- **Extra event types.** The PRD's TRK-03 list has no event for creating a trip, skipping it, or sending it to the exception state. Added `scheduled`, `skipped` and `exception` so every state change is still saved as an event.
- **"Can't do this trip" uses only PRD section 9 transitions.** A driver who cannot do a route moves each trip as follows: `assigned` → `reassigned` (the original assignment is withdrawn), and `en_route`, `at_pickup`, `boarded` or `at_destination` → `exception`. Section 9 has no `assigned` → `exception` or `in_transit` → `exception` transition, so a driver cannot cancel while riders are in transit; the app says to finish the trip or call operations. The route plan becomes `cancelled`. Finding a replacement driver (dispatch recovery) is a later milestone, and until then riders are told "we're arranging an update", never that a replacement exists.
- **`in_transit` is automatic.** When the last pickup of a route is resolved (boarded or no-show), boarded trips move to `in_transit` in the same transaction, with the driver as the actor. This saves a tap that would add no information.
- **Home hand-over is not enforced yet.** "Dropped" completes a trip without the guardian receiver code (HND-03, P1). The event records no hand-over proof, and nothing in the UI claims one.

## Driver app and tracking
- **Start is gated by date, not time of day.** A route can be started on the day its first pickup happens (a night shift's morning return is the next day). There is no earliest-start time, so the demo works at any time under the pinned clock.
- **Driver events use the real wall clock.** Live events, positions and staleness use real time; planning, schedules and document validity use the pinned demo clock.
- **Location is only accepted for an active route and is deleted when it ends.** A position from a driver with no started route is rejected. The latest position is removed when the route completes or is cancelled; the ping history stays in `location_pings`.
- **The geofence only prompts.** Within 100 m of the next stop the driver is asked to confirm arrival; GPS alone never changes a trip's state.
- **Rooms.** A rider's socket receives events for that rider's own trips only (via `rider:<id>` rooms for the rider and any guardian with an account). Ops joins `ops`. A rider's payload never names another rider's trip.
- **Routes are cached geometry, not road routes.** Waypoints are straight segments from the driver's home through each stop, saved when the planner commits (Demo: no routing service).

## Planner (earlier milestone)
- **Standby is a last resort.** Standby drivers are used only when no regular driver qualifies, with a warning in the run log.
- **Pool requests without approval are planned solo.** Only riders in the same approved pool, or siblings of one household, share a vehicle.
- **Arrival deadlines are not modelled.** The seeded data has no school or shift start times.

## Schedule and credits (earlier milestones)
- **Demo clock is 06:00 IST on Monday 30 Nov 2026**, before the first pickup of the day.
- **Late skips are refused**, not sent for approval. The PRD allows approved exceptions; there is no approval flow yet.
- **A skip's credit** is the monthly base price divided by a typical month's trips. It is recorded in the ledger but not applied to an invoice yet.
