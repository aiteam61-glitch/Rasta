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

## Live trip, SOS and notifications
- **`scheduled` events make no notification.** The generator creates next week's trips every night; a notice for each would be noise. Every other trip event does.
- **Recipients are the paying account plus guardians with an account.** A guardian without an account (a phone number only) gets nothing: there is no SMS in the prototype.
- **SOS is a trip event, not a new incident system.** It is saved as an `sos` event, an audit entry and high-priority notifications. There is no incident table, assignment or resolution flow yet (the PRD's SOS handling is P1). It is shown as Demo and states that no emergency service is contacted.
- **SOS is for active rides only.** A second press within 2 minutes, or a retry with the same key, returns the first alert instead of creating another.
- **The verified badge means "documents approved", nothing more.** It is computed from the seeded driver and vehicle documents for the ride's date, labelled Demo, and the text says it is not a background check. A driver with an expired licence shows "Documents need attention".
- **Photos are placeholders.** The driver card draws initials and says so. The mockup's "verified, 6 years driving" and "backup assigned within 3 minutes" are not shown: neither is something the system can honestly claim.
- **The driver's phone number is shown only while the ride is confirmed or under way.** It is hidden after the ride and before a driver is confirmed.
- **ETA follows the rest of the route.** Straight lines at 22 km/h with a 1.3 road factor, plus 2 minutes at each unfinished stop before the rider's own, so a later pickup takes longer than a straight line to it. It is labelled an estimate.
- **A rider sees only their own pickup and drop-off.** Other children's homes on a shared route are never in the payload.
- **Browser notifications only work while a tab is open.** There is no service worker or push server. They are shown only after the person turns them on, and the permission is re-checked when they return to the tab.
- **Notifications are pushed after the request succeeds.** Services queue them in an outbox; the route sends them once the transaction has committed and drops them if it failed.
- **Notification priority** is a column (`normal` or `high`), added by an additive migration. SOS, route deviation, and "driver can't do a route" (for ops) are high.

## Dispatch recovery
- **Recovery runs automatically on a cancellation, and the incident exists first.** The incident row is written in the same transaction as the cancellation, so a failure in the search can never hide it: it stays "open" with a "Find replacement" button.
- **Recovery reuses the planner's checks instead of a second rule set.** Each candidate is evaluated by running the planner for just the affected trips with that one driver. A replacement therefore cannot break a rule a first-time assignment could not. Planner-only extras: a limit of 30 minutes' driving to the first pickup, and a lateness check against the pickup window using the demo clock.
- **A larger vehicle may stand in for a smaller one.** Auto riders may ride in a car or van (so the standby car can take an auto route), van riders only in a van. The riders keep their booking and price; the log says a larger vehicle stands in. The PRD groups by service class for planning but is silent on substitution in recovery.
- **"Spare capacity" means a free driver with enough seats.** Recovery does not merge riders into another driver's published route: a driver with a clashing route is ruled out ("already on a route…"). Merging is possible later and would need that route rebuilt.
- **The standby step takes every standby driver on the roster**, not a named "assigned standby": there is no per-date standby rota in the data yet.
- **The partner fleet is only ever an offer.** It is a constant in code (a simulated fleet of up to 6 seats, 25 minutes away). Operations chooses what it answers when simulating a cancellation. A partner offer leaves the trips unassigned and the incident unresolved, and riders are told it is not confirmed. There is no partner booking or driver record.
- **Only riders who can be picked up are replaced.** A rider who has already boarded stays in `exception`, is flagged "needs attention", and the incident stays unresolved: moving them to a driver who would collect them from home makes no sense, and a safe transfer is a human decision (PRD 24.1).
- **`exception` → `reassigned` → `assigned`** are two recorded transitions (both allowed by the PRD 9 table), so the trip's history shows both.
- **Closing needs an outcome and a note.** The remedy (alternative time, credit, refund, partner fleet) is recorded as a decision with an audit entry. Applying a credit or refund to the ledger is left to the billing milestone, and the screen says so.
- **Riders are told at-risk once per incident.** Retrying an unresolved incident does not send the same alert again; operations gets a notification per attempt.
- **Operations sees "Waiting for a driver", riders see "We're arranging an update".** The shared trip-state labels are written for riders.
- **Other incident kinds are records, not workflows.** "Open incident" for a vehicle issue, delay or safety concern creates a tracked record with the affected riders and a closing outcome. It does not move trips. Safety incidents and SOS handling beyond this are P1.
- **The dev reset also clears incidents.** Incidents are wiped and reseeded empty with the rest of the demo data.

## Child handover
- **One code per guardian, not one shared code.** The brief says the driver sees the receiver's name and photo after entering the code, and that every authorised guardian gets a code. A single shared code could not identify who is at the door, so each authorised guardian with a phone gets their own code for that child and that trip.
- **Fixed PINs work like codes.** A guardian's PIN is matched in the same entry box and counts toward the same three-attempt lock. A PIN is only valid for that guardian's own child. It is shown once and stored as a hash, so a lost card means a new PIN.
- **Codes are 4 digits and protected by the lock, not the hash.** 10,000 values can be guessed offline from a hash, so the hash is only to keep codes out of plain database dumps. The real protection is three attempts, the 30-minute expiry, and the alerts.
- **The Demo SMS panel is unauthenticated, in demo mode only.** It stands in for the guardian's phone and shows codes, so it is switched off (404) when demo mode is off. No code is ever shown to the driver, and notifications never contain one.
- **Expiry starts when the driver confirms arrival at the home**, not when the code is sent. Reissue by operations restarts it. A wrong guess and an expired code are different outcomes: expiry does not use up an attempt.
- **A lock or no-one-home cannot be cleared by the driver or by operations verifying for them.** Operations can only reissue fresh codes (with a recorded reason) after checking; the child is still released only by a valid code, PIN or photo check.
- **Photo check is human judgement.** Under "code or photo" the driver picks the guardian whose photo matches. It is allowed only for that rule and only for authorised guardians, is logged, and is blocked once locked or expired. It is a demo of the process, not face recognition.
- **Self-drop needs three things:** the rule is set, the child is 12 or over, and the parent's opt-in is on record and not withdrawn. Missing any one, the child is treated as code-required. Choosing another rule revokes the opt-in.
- **Only the parent who set the child up manages guardians.** A guardian with their own account can see the child's trips but not change who may collect them.
- **Photos are small images stored in the database** (resized in the browser to 160 px, under 150 KB). Seeded guardians use drawn initials, labelled as placeholders.
- **The ID card QR is signed with a demo secret** (`QR_SECRET`). It proves the code came from Rasta, not who is holding the card.
- **Nobody-home timings are configuration:** 5 minutes at the door before calls, 10 minutes after the tasks before operations is alerted automatically. The driver can alert operations at any point after the wait begins.
- **Only guardians with a phone get call tasks and SMS.** Others are reachable only by receiver card.
- **The simulator waits at a home drop-off.** It is a driver client and cannot read a family's SMS, so `--auto` stops there and leaves the handover to a person in the driver app.
- **Outbound school drop-offs have no guardian handover.** The requirement covers home drop-offs.

## Billing and economics
- **The price config stays one typed object; only the tax line is editable.** Bands, multipliers and the cut-off remain in code (`PRICING_CONFIG`) and are shown read-only. Operations can change the tax rate and label, saved in `app_settings` with an audit entry. Quotes during onboarding still use the built-in rate; invoices use the edited one.
- **Issued invoices keep their tax rate.** An unpaid invoice's credits are refreshed when it is shown or paid (so a new skip is reflected and the charge matches the screen), but its base price and tax rate are fixed at issue. A paid invoice is frozen.
- **Credits apply first in, first out.** A credit counts from the date of the skipped trip (or when it was recorded). It goes to the first invoice not yet paid and issued, carrying forward if that invoice is already paid. Credits are capped at the price, with the remainder carried over, and tax is worked out on the net price.
- **Invoices are the full monthly price.** No proration for a plan that starts or ends mid-month, and pauses do not reduce the invoice. Simplification for the demo.
- **Three simulated payment states, chosen by the demo control.** The payer picks what the "provider" answers. A pending payment is settled by a separate provider answer; the same answer twice is harmless and a contradicting one is refused. A frontend message is never treated as proof of payment. Refunds and disputes exist as invoice states but have no flow yet.
- **A credit is a ledger row, never an edited balance.** Nothing is overwritten.
- **Invoice generation is an operations action, not a job.** Seeded data has November (paid) and December (pending) invoices; "Generate invoices" creates later months. A nightly or monthly schedule is a later step.
- **Economics is per route per date, extrapolated to a month.** Today's riders are assumed to ride every service day; runs per month = days per week x 4.33. A rider's price is split evenly across their two directions.
- **Break-even riders uses the route's average revenue per rider** (the actual plan mix, as the PRD asks). The opening threshold is the riders needed to reach the required margin. Costs that grow with revenue (fees, expected credits, standby) are percentages; the rest are fixed per route.
- **The defaults are tuned so the seeded schedule has routes in every state.** They are fictional, labelled Illustrative everywhere, and the form refuses combinations (revenue-linked costs plus margin of 100% or more) that no route could ever meet.
- **Waitlist areas are grouped by about one square kilometre and by school or work path.** Only people still "waiting" count; those with no location are left out. The new route is assumed to use the chosen vehicle (a van by default), to be pooled, and to run both ways. The threshold ignores whether a driver exists: opening a route still needs operations to approve it with confirmed supply.
- **Waitlist order is by request time, oldest first,** and is shown. No one is promised a seat or a date, and the screen says so.
- **The seeded waitlist adds three parent accounts** (fictitious) to the demo role switcher, noted as waitlisted.
- **Malformed request bodies now return 400**, not 500 (found while testing the assumptions form).

## UI polish pass
- **Design tokens live in Tailwind v4's CSS-first theme.** Tailwind 4 has no `tailwind.config.js`; `@theme inline` in `apps/web/src/index.css` maps the Calm Trust palette (`ct-teal`, `ct-amber`, `ct-green`, `ct-urgent`, `ct-ink`, `ct-line` and the rest) onto runtime CSS variables. Because they point at variables, the driver's dark mode re-themes every `bg-ct-*` class for free.
- **Red means SOS or urgent, and nothing else.** It is used for the SOS button, unresolved incidents, a locked or escalated handover, trips with no driver, and high-priority alerts. Errors, validation messages, "loses money", payment failed, no-show and "documents need attention" are amber or neutral. The ops alerts box is red only when it holds an alert.
- **Every status is an icon and words.** `StatusChip` requires a label and has a default icon per tone; `Timeline` adds a Done / Now / Next word beside each marker.
- **A disabled button has to say why.** `Button` accepts `whyDisabled` and prints it under the button. A control that cannot be pressed for no stated reason would be a dead button.
- **Tabs that lead nowhere were left out.** The mockups' Safety, Earnings, Plan and Profile tabs have no screens, so the rider bar is Today, Alerts, Billing and Family, and the driver app has no bottom bar. School and employer admin sign-ins are explained, not offered as buttons.
- **Tap targets of 44px are enforced globally** (every button, select, summary and text input), and the driver app keeps its 56px minimum. Focus is a 3px amber ring everywhere (white on teal and on the dark theme).
- **Loading is a skeleton, empty is a sentence.** `PageSkeleton` announces one "Loading…" to a screen reader and respects reduced motion; `EmptyState` says what the area is, why it is empty and what to do.
- **The logo is `apps/web/public/logo.svg`,** used in the top bar, the login screen and as the favicon.
