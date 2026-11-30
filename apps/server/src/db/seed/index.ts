import type { SQLiteTable } from "drizzle-orm/sqlite-core";
import { PRICING_CONFIG, creditPerTripPaise, invoiceTotals } from "@rasta/shared";
import type { Db } from "../client.js";
import { hashSecret, initialsAvatar } from "../../modules/handover/secrets.js";
import * as s from "../schema.js";
import {
  BRIGHTWAVE_JOIN_CODE, CHILDREN, WAITLIST_SEED, COMPANY_CALENDAR, EXTRA_ORGS, SEARCHABLE_PLACES, COMPANY_PLACE, DEPOT_PLACE, DRIVERS, EMPLOYEES, FAMILIES, GROUPS, HISTORY_RANGE, IDS,
  ROSTER_RANGE, SCHOOL_CALENDAR, SCHOOL_PLACE, SHIFT_TIMES, SKIPPED_DEMO, SUBSCRIPTION_START,
  type EmployeeSeed, type PlaceSeed,
} from "./data.js";

const SEED_CREATED = "2026-11-01T00:00:00.000Z";

// ---- Deterministic time helpers (all local times are Asia/Kolkata, +05:30) ------------------------------

const MIN = 60_000;
function at(date: string, hhmm: string, plusMin = 0): string {
  const [h, m] = hhmm.split(":").map(Number) as [number, number];
  return new Date(Date.parse(`${date}T00:00:00+05:30`) + (h * 60 + m + plusMin) * MIN).toISOString();
}
function addDays(date: string, n: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}
function isoWeekday(date: string): number {
  const d = new Date(`${date}T00:00:00Z`).getUTCDay();
  return d === 0 ? 7 : d;
}
function* dateRange(start: string, end: string) {
  for (let d = start; d <= end; d = addDays(d, 1)) yield d;
}
/** Small stable pseudo-random integer in [lo, hi] derived from a string; no Math.random so runs repeat exactly. */
function jitter(key: string, lo: number, hi: number): number {
  let h = 7;
  for (const ch of key) h = (h * 31 + ch.charCodeAt(0)) % 100_003;
  return lo + (h % (hi - lo + 1));
}

function insertAll<T extends SQLiteTable>(db: Db, table: T, rows: T["$inferInsert"][]): void {
  for (let i = 0; i < rows.length; i += 200) db.insert(table).values(rows.slice(i, i + 200)).run();
}

type Insert<T extends SQLiteTable> = T["$inferInsert"];

// ---- Seed ------------------------------------------------------------------------------------------------

export function seedDatabase(db: Db): void {
  // Places
  const placeMap = new Map<string, PlaceSeed>();
  for (const p of [SCHOOL_PLACE, COMPANY_PLACE, DEPOT_PLACE, ...FAMILIES.map((f) => f.home), ...EMPLOYEES.map((e) => e.home), ...DRIVERS.map((d) => d.home)]) placeMap.set(p.id, p);
  const placeRows: Insert<typeof s.places>[] = [...placeMap.values()].map((p) => ({ id: p.id, label: p.label, kind: p.kind, address: p.address, locality: localityName(p), lat: p.lat, lng: p.lng }));
  placeRows.push(
    ...EXTRA_ORGS.map((o): Insert<typeof s.places> => ({ id: o.place.id, label: o.place.label, kind: o.place.kind, address: o.place.address, locality: localityName(o.place), lat: o.place.lat, lng: o.place.lng })),
    ...SEARCHABLE_PLACES.map((p): Insert<typeof s.places> => ({ id: p.id, label: p.label, kind: "landmark", address: p.address, locality: p.locality, lat: p.lat, lng: p.lng, searchable: true })),
  );
  insertAll(db, s.places, placeRows);

  // Organisations
  insertAll(db, s.organisations, [
    { id: IDS.school, type: "school", name: "Sunrise Public School (fictional)", placeId: SCHOOL_PLACE.id, createdAt: SEED_CREATED },
    { id: IDS.company, type: "company", name: "Brightwave Technologies (fictional)", placeId: COMPANY_PLACE.id, joinCode: BRIGHTWAVE_JOIN_CODE, createdAt: SEED_CREATED },
    ...EXTRA_ORGS.map((o): Insert<typeof s.organisations> => ({ id: o.id, type: o.type, name: o.name, placeId: o.place.id, joinCode: o.joinCode, createdAt: SEED_CREATED })),
  ]);

  // Users
  const userRows: Insert<typeof s.users>[] = [
    { id: IDS.ops, phone: "+919000000001", name: "Meera Kapoor", role: "ops_admin", organisationId: null, createdAt: SEED_CREATED },
    { id: IDS.schoolAdmin, phone: "+919000000002", name: "Anil Verma", role: "school_admin", organisationId: IDS.school, createdAt: SEED_CREATED },
    { id: IDS.hrAdmin, phone: "+919000000003", name: "Farah Sheikh", role: "hr_admin", organisationId: IDS.company, createdAt: SEED_CREATED },
    ...FAMILIES.map((f): Insert<typeof s.users> => ({ id: f.parentUserId, phone: f.parentPhone, name: f.parentName, role: "parent", organisationId: null, createdAt: SEED_CREATED })),
    ...EMPLOYEES.map((e): Insert<typeof s.users> => ({ id: `usr_emp_${e.n}`, phone: `+91900002000${e.n}`, name: e.name, role: "adult", organisationId: null, createdAt: SEED_CREATED })),
    ...DRIVERS.map((d): Insert<typeof s.users> => ({ id: `usr_drv_${d.n}`, phone: `+91900003000${d.n}`, name: d.name, role: "driver", organisationId: null, createdAt: SEED_CREATED })),
  ];
  insertAll(db, s.users, userRows);

  // Riders, children, guardians
  const familyByKey = new Map(FAMILIES.map((f) => [f.key, f]));
  const riderHome = new Map<string, PlaceSeed>();
  const riderRows: Insert<typeof s.riders>[] = [];
  for (const c of CHILDREN) {
    const fam = familyByKey.get(c.family)!;
    riderRows.push({ id: `rdr_${c.key}`, kind: "child", name: c.name, age: c.grade + 5, userId: null, organisationId: IDS.school, homePlaceId: fam.home.id, createdAt: SEED_CREATED });
    riderHome.set(`rdr_${c.key}`, fam.home);
  }
  for (const e of EMPLOYEES) {
    riderRows.push({ id: `rdr_emp_${e.n}`, kind: "adult", name: e.name, age: e.age, userId: `usr_emp_${e.n}`, organisationId: IDS.company, homePlaceId: e.home.id, createdAt: SEED_CREATED });
    riderHome.set(`rdr_emp_${e.n}`, e.home);
  }
  insertAll(db, s.riders, riderRows);
  insertAll(db, s.children, CHILDREN.map((c) => ({ riderId: `rdr_${c.key}`, schoolId: IDS.school, grade: c.grade, familyKey: c.family, handoverRule: c.handoverRule ?? "code_required" })));

  const guardianRows: Insert<typeof s.guardians>[] = [];
  for (const c of CHILDREN) {
    const fam = familyByKey.get(c.family)!;
    guardianRows.push({ id: `gd_${c.key}_1`, childRiderId: `rdr_${c.key}`, userId: fam.parentUserId, name: fam.parentName, phone: fam.parentPhone, relation: "Parent", isPrimary: true, authorisedHandover: true, photo: initialsAvatar(fam.parentName) });
    if (fam.secondGuardian) {
      const g = fam.secondGuardian;
      guardianRows.push({ id: `gd_${c.key}_2`, childRiderId: `rdr_${c.key}`, userId: null, name: g.name, phone: g.phone, relation: g.relation, isPrimary: false, priority: 2, authorisedHandover: g.authorisedHandover, photo: initialsAvatar(g.name), ...(g.pin ? { pinHash: hashSecret(g.pin, `seed-${c.key}`), pinSetAt: SEED_CREATED } : {}) });
    }
  }
  insertAll(db, s.guardians, guardianRows);

  // Calendars
  insertAll(db, s.calendarEntries, [
    ...SCHOOL_CALENDAR.map((e) => ({ ...e, organisationId: IDS.school })),
    ...COMPANY_CALENDAR.map((e) => ({ ...e, organisationId: IDS.company })),
  ]);
  const companyHolidays = new Set(COMPANY_CALENDAR.map((e) => e.date));

  // Monthly roster: one row per employee per date
  const rosterRows: Insert<typeof s.rosters>[] = [];
  for (const e of EMPLOYEES) {
    for (const date of dateRange(ROSTER_RANGE.start, ROSTER_RANGE.end)) {
      const { shift, note } = rosterShift(e, date, companyHolidays);
      const t = SHIFT_TIMES[e.shift];
      const working = shift === "day" || shift === "evening" || shift === "night";
      rosterRows.push({
        id: `ros_${e.n}_${date}`, organisationId: IDS.company, riderId: `rdr_emp_${e.n}`, month: date.slice(0, 7), date, shift,
        shiftStart: working ? t.start : null, shiftEnd: working ? t.end : null, note,
      });
    }
  }
  insertAll(db, s.rosters, rosterRows);

  // Vehicles, drivers, documents
  insertAll(db, s.vehicles, DRIVERS.map((d) => ({ id: `veh_${d.n}`, type: d.vehicle.type, registration: d.vehicle.registration, capacity: d.vehicle.capacity, state: "active" as const })));
  insertAll(db, s.drivers, DRIVERS.map((d) => ({ id: `drv_${d.n}`, userId: `usr_drv_${d.n}`, name: d.name, state: "approved" as const, isStandby: d.standby, vehicleId: `veh_${d.n}`, reliability: d.reliability, homePlaceId: d.home.id })));
  const docRows: Insert<typeof s.documents>[] = [];
  for (const d of DRIVERS) {
    docRows.push({ id: `doc_drv_${d.n}_licence`, ownerType: "driver", ownerId: `drv_${d.n}`, docType: "licence", reference: `DEMO-LIC-${d.n}`, validUntil: d.licenceValidUntil, status: d.licenceStatus });
    docRows.push({ id: `doc_drv_${d.n}_badge`, ownerType: "driver", ownerId: `drv_${d.n}`, docType: "badge", reference: `DEMO-BADGE-${d.n}`, validUntil: "2027-06-30", status: "valid" });
    // Driver 3's vehicle insurance is valid but expires soon, so "expiring" states have something to show.
    docRows.push({ id: `doc_veh_${d.n}_insurance`, ownerType: "vehicle", ownerId: `veh_${d.n}`, docType: "insurance", reference: `DEMO-INS-${d.n}`, validUntil: d.n === 3 ? "2026-12-15" : "2027-08-31", status: "valid" });
    docRows.push({ id: `doc_veh_${d.n}_permit`, ownerType: "vehicle", ownerId: `veh_${d.n}`, docType: "permit", reference: `DEMO-PERMIT-${d.n}`, validUntil: "2027-03-31", status: "valid" });
  }
  insertAll(db, s.documents, docRows);

  // Pools and approvals
  insertAll(db, s.pools, [
    { id: "pool_maple", name: "Maple Heights school pool", kind: "school", status: "active", maxDetourMinutes: 12 },
    { id: "pool_day", name: "Day-shift commute pool", kind: "commute", status: "active", maxDetourMinutes: 15 },
    { id: "pool_night", name: "Night-shift commute pool", kind: "commute", status: "active", maxDetourMinutes: 15 },
  ]);
  const poolOfGroup: Record<string, string> = { g_maple: "pool_maple", g_day: "pool_day", g_night: "pool_night" };
  const approvalRows: Insert<typeof s.poolApprovals>[] = [];
  for (const c of CHILDREN.filter((x) => x.mode === "pool")) {
    approvalRows.push({ id: `pa_${c.key}`, poolId: poolOfGroup[c.group]!, riderId: `rdr_${c.key}`, approvedByUserId: familyByKey.get(c.family)!.parentUserId, approvedAt: "2026-11-02T05:00:00.000Z" });
  }
  for (const e of EMPLOYEES.filter((x) => x.mode === "pool")) {
    approvalRows.push({ id: `pa_emp_${e.n}`, poolId: poolOfGroup[e.group]!, riderId: `rdr_emp_${e.n}`, approvedByUserId: `usr_emp_${e.n}`, approvedAt: "2026-11-02T05:00:00.000Z" });
  }
  insertAll(db, s.poolApprovals, approvalRows);

  // Consents
  const consentRows: Insert<typeof s.consents>[] = [];
  for (const c of CHILDREN) {
    const uid = familyByKey.get(c.family)!.parentUserId;
    consentRows.push({ id: `con_${c.key}_loc`, subjectRiderId: `rdr_${c.key}`, consentingUserId: uid, scope: "location_tracking", version: "demo-v1", grantedAt: "2026-11-01T05:00:00.000Z" });
    if (c.handoverRule === "self_drop") consentRows.push({ id: `con_${c.key}_selfdrop`, subjectRiderId: `rdr_${c.key}`, consentingUserId: uid, scope: "self_drop", version: "demo-v1", grantedAt: "2026-11-02T05:00:00.000Z" });
    if (c.mode === "pool") consentRows.push({ id: `con_${c.key}_pool`, subjectRiderId: `rdr_${c.key}`, consentingUserId: uid, scope: "pooling", version: "demo-v1", grantedAt: "2026-11-02T05:00:00.000Z" });
  }
  for (const e of EMPLOYEES) {
    consentRows.push({ id: `con_emp_${e.n}_loc`, subjectRiderId: `rdr_emp_${e.n}`, consentingUserId: `usr_emp_${e.n}`, scope: "location_tracking", version: "demo-v1", grantedAt: "2026-11-01T05:00:00.000Z" });
    consentRows.push({ id: `con_emp_${e.n}_data`, subjectRiderId: `rdr_emp_${e.n}`, consentingUserId: `usr_emp_${e.n}`, scope: "data_processing", version: "demo-v1", grantedAt: "2026-11-01T05:00:00.000Z" });
  }
  insertAll(db, s.consents, consentRows);

  // Subscriptions
  const subRows: Insert<typeof s.subscriptions>[] = [];
  for (const c of CHILDREN) {
    const fam = familyByKey.get(c.family)!;
    subRows.push({
      id: `sub_${c.key}`, riderId: `rdr_${c.key}`, ownerUserId: fam.parentUserId, plan: "school_return", state: "active",
      originPlaceId: fam.home.id, destinationPlaceId: SCHOOL_PLACE.id, serviceDays: JSON.stringify([1, 2, 3, 4, 5]),
      outboundStart: c.outbound[0], outboundEnd: c.outbound[1], returnStart: c.ret[0], returnEnd: c.ret[1],
      vehicleClass: c.vehicleClass, mode: c.mode, poolId: c.mode === "pool" ? poolOfGroup[c.group]! : null,
      monthlyPricePaise: c.pricePaise, startDate: SUBSCRIPTION_START, endDate: null, createdAt: SEED_CREATED,
    });
  }
  for (const e of EMPLOYEES) {
    const t = SHIFT_TIMES[e.shift];
    subRows.push({
      id: `sub_emp_${e.n}`, riderId: `rdr_emp_${e.n}`, ownerUserId: `usr_emp_${e.n}`, plan: "corporate_roster", state: "active",
      originPlaceId: e.home.id, destinationPlaceId: COMPANY_PLACE.id, serviceDays: "[]", shiftType: e.shift, scheduleSource: "hr_roster",
      outboundStart: t.outbound[0], outboundEnd: t.outbound[1], returnStart: t.ret[0], returnEnd: t.ret[1],
      vehicleClass: e.vehicleClass, mode: e.mode, poolId: e.mode === "pool" ? poolOfGroup[e.group]! : null,
      monthlyPricePaise: e.mode === "pool" ? 280000 : 420000, startDate: SUBSCRIPTION_START, endDate: null, createdAt: SEED_CREATED,
    });
  }
  insertAll(db, s.subscriptions, subRows);

  // Facts the trip generator must respect: a pause, an approved skip (with its credit) and a leave.
  insertAll(db, s.subscriptionPauses, [{ id: "pause_diya", subscriptionId: "sub_diya", startDate: "2026-12-04", endDate: "2026-12-04", reason: "Family function", createdByUserId: "usr_parent_shetty", createdAt: "2026-11-28T10:00:00.000Z" }]);
  insertAll(db, s.leaves, [{ id: "leave_karthik", riderId: "rdr_emp_1", startDate: "2026-12-04", endDate: "2026-12-04", reason: "Personal leave", status: "approved", createdAt: "2026-11-27T10:00:00.000Z" }]);
  const kabir = CHILDREN.find((c) => c.key === "kabir")!;
  insertAll(db, s.credits, [{
    id: "cr_kabir_20261202", subscriptionId: "sub_kabir", tripId: null, reason: "Skipped before cut-off (2026-12-02 return trip)",
    amountPaise: creditPerTripPaise(kabir.pricePaise, 5, 2, PRICING_CONFIG.weeksPerMonth), actorUserId: "usr_parent_menon", reversalOf: null, createdAt: "2026-11-29T12:00:00.000Z",
  }]);
  insertAll(db, s.skips, [{ id: "skip_kabir_20261202", subscriptionId: "sub_kabir", serviceDate: "2026-12-02", direction: "return", tripId: null, creditId: "cr_kabir_20261202", status: "approved", actorUserId: "usr_parent_menon", createdAt: "2026-11-29T12:00:00.000Z" }]);

  seedHistory(db, riderHome, rosterRows);
}

function localityName(p: PlaceSeed): string {
  return { lakeview: "Lakeview Colony", maple: "Maple Heights", temple: "Temple Road", orchard: "Orchard Enclave" }[p.locality];
}

function rosterShift(e: EmployeeSeed, date: string, companyHolidays: Set<string>): { shift: "day" | "evening" | "night" | "weekly_off" | "leave"; note: string | null } {
  if (e.leave && date >= e.leave[0] && date <= e.leave[1]) return { shift: "leave", note: "Approved leave" };
  if (companyHolidays.has(date)) return { shift: "weekly_off", note: "Company holiday" };
  if (e.weeklyOff.includes(isoWeekday(date))) return { shift: "weekly_off", note: "Weekly off" };
  return { shift: e.shift, note: null };
}

// ---- Completed history ---------------------------------------------------------------------------------------

interface TripDraft {
  id: string;
  subId: string;
  riderId: string;
  isChild: boolean;
  userIds: string[]; // who is notified
  childKey?: string;
  /** The date the pickup actually happens (used for event times). */
  date: string;
  /** The date the trip belongs to: for a night shift, the date the shift starts. */
  serviceDate: string;
  dayOffset: 0 | 1;
  dir: "outbound" | "return";
  ws: string;
  we: string;
  group: string;
  skipped: boolean;
}

function seedHistory(db: Db, riderHome: Map<string, PlaceSeed>, rosterRows: Insert<typeof s.rosters>[]): void {
  const drafts: TripDraft[] = [];
  const familyByKey = new Map(FAMILIES.map((f) => [f.key, f]));
  const schoolHolidays = new Set(SCHOOL_CALENDAR.filter((e) => e.type === "holiday").map((e) => e.date));

  for (const date of dateRange(HISTORY_RANGE.start, HISTORY_RANGE.end)) {
    if (isoWeekday(date) > 5 || schoolHolidays.has(date)) continue;
    for (const c of CHILDREN) {
      for (const dir of ["outbound", "return"] as const) {
        const w = dir === "outbound" ? c.outbound : c.ret;
        drafts.push({
          id: `trip_${c.key}_${date}_${dir === "outbound" ? "o" : "r"}`, subId: `sub_${c.key}`, riderId: `rdr_${c.key}`, isChild: true, childKey: c.key,
          userIds: [familyByKey.get(c.family)!.parentUserId], date, serviceDate: date, dayOffset: 0, dir, ws: w[0], we: w[1], group: c.group,
          skipped: c.key === SKIPPED_DEMO.child && date === SKIPPED_DEMO.date && dir === SKIPPED_DEMO.direction,
        });
      }
    }
  }
  for (const row of rosterRows) {
    if (row.shift !== "day" && row.shift !== "evening" && row.shift !== "night") continue;
    const e = EMPLOYEES.find((x) => `rdr_emp_${x.n}` === row.riderId)!;
    const t = SHIFT_TIMES[row.shift];
    const retDate = t.returnNextDay ? addDays(row.date, 1) : row.date;
    const legs = [
      { dir: "outbound" as const, date: row.date, w: t.outbound },
      { dir: "return" as const, date: retDate, w: t.ret },
    ];
    for (const leg of legs) {
      if (leg.date < HISTORY_RANGE.start || leg.date > HISTORY_RANGE.end) continue;
      drafts.push({
        id: `trip_emp_${e.n}_${row.date}_${leg.dir === "outbound" ? "o" : "r"}`, subId: `sub_emp_${e.n}`, riderId: row.riderId, isChild: false,
        userIds: [`usr_emp_${e.n}`], date: leg.date, serviceDate: row.date, dayOffset: leg.date === row.date ? 0 : 1, dir: leg.dir, ws: leg.w[0], we: leg.w[1], group: e.group, skipped: false,
      });
    }
  }

  // Group active trips into route plans.
  const groups = new Map<string, TripDraft[]>();
  for (const d of drafts.filter((x) => !x.skipped)) {
    const key = `${d.serviceDate}|${d.dir}|${d.group}`;
    (groups.get(key) ?? groups.set(key, []).get(key)!).push(d);
  }

  const planRows: Insert<typeof s.routePlans>[] = [];
  const stopRows: Insert<typeof s.routeStops>[] = [];
  const tripRows: Insert<typeof s.trips>[] = [];
  const eventRows: Insert<typeof s.tripEvents>[] = [];
  const pingRows: Insert<typeof s.locationPings>[] = [];
  const noteRows: Insert<typeof s.notifications>[] = [];

  const guardianOf = (childKey: string) => `gd_${childKey}_1`;

  for (const key of [...groups.keys()].sort()) {
    const members = groups.get(key)!;
    const first = members[0]!;
    const driver = DRIVERS[GROUPS[first.group]!.driver - 1]!;
    const planId = `rp_${first.serviceDate}_${first.dir === "outbound" ? "o" : "r"}_${first.group}`;
    const destination = members[0]!.isChild ? SCHOOL_PLACE : COMPANY_PLACE;
    const n = members.length;
    const outbound = first.dir === "outbound";

    planRows.push({
      id: planId, serviceDate: first.serviceDate, direction: first.dir, driverId: `drv_${driver.n}`, vehicleId: `veh_${driver.n}`, status: "completed",
      explanation: `Seeded history (Demo): ${driver.name} is the regular driver for this group (rider continuity); ${driver.vehicle.type} with ${driver.vehicle.capacity} seats for ${n} rider(s).`,
      createdAt: at(addDays(first.date, -1), "20:00"),
    });

    // Stop sequence and planned times
    const planOffset = (i: number) => (outbound ? 8 * i : 15 + 12 * i);
    interface Stop { place: PlaceSeed; time: string }
    const waypoints: Stop[] = [{ place: driver.home, time: at(first.date, first.ws, -10) }];
    let seq = 0;
    const arrivedDestOffset = outbound ? 8 * n + 18 + jitter(planId, -3, 4) : 0;
    if (outbound) {
      members.forEach((m, i) => {
        const place = riderHome.get(m.riderId)!;
        stopRows.push({ id: `${planId}_s${seq}`, routePlanId: planId, tripId: m.id, seq: seq++, placeId: place.id, stopType: "pickup", plannedTime: at(m.date, m.ws, planOffset(i)) });
        waypoints.push({ place, time: at(m.date, m.ws, planOffset(i)) });
      });
      stopRows.push({ id: `${planId}_s${seq}`, routePlanId: planId, tripId: null, seq: seq++, placeId: destination.id, stopType: "dropoff", plannedTime: at(first.date, first.ws, arrivedDestOffset) });
      waypoints.push({ place: destination, time: at(first.date, first.ws, arrivedDestOffset) });
    } else {
      stopRows.push({ id: `${planId}_s${seq}`, routePlanId: planId, tripId: null, seq: seq++, placeId: destination.id, stopType: "pickup", plannedTime: at(first.date, first.ws, 0) });
      waypoints.push({ place: destination, time: at(first.date, first.ws, 0) });
      members.forEach((m, i) => {
        const place = riderHome.get(m.riderId)!;
        stopRows.push({ id: `${planId}_s${seq}`, routePlanId: planId, tripId: m.id, seq: seq++, placeId: place.id, stopType: "dropoff", plannedTime: at(m.date, m.ws, planOffset(i)) });
        waypoints.push({ place, time: at(m.date, m.ws, planOffset(i)) });
      });
    }

    // Per-trip events
    const boardedOffsets = members.map((m, i) => (outbound ? planOffset(i) : 0) + jitter(`${m.id}a`, outbound ? -2 : 0, 3) + 2 + (outbound ? 0 : i));
    const lastBoard = Math.max(...boardedOffsets);
    members.forEach((m, i) => {
      const home = riderHome.get(m.riderId)!;
      const pickupPlace = outbound ? home : destination;
      const dropPlace = outbound ? destination : home;
      const arrivedPickup = boardedOffsets[i]! - 2;
      const arrivedDest = outbound ? arrivedDestOffset : planOffset(i) + jitter(`${m.id}d`, 0, 4);
      const dropped = arrivedDest + 2 + (outbound ? i : 0);
      const driverUser = `usr_drv_${driver.n}`;
      const mk = (type: Insert<typeof s.tripEvents>["type"], iso: string, actor: string, place: PlaceSeed, payload: object | null = null) => {
        const id = `ev_${m.id}_${type}`;
        eventRows.push({ id, tripId: m.id, type, actorUserId: actor, idempotencyKey: id, lat: place.lat, lng: place.lng, payload: payload ? JSON.stringify(payload) : null, createdAt: iso });
        return id;
      };
      mk("assigned", at(addDays(m.date, -1), "20:00"), IDS.ops, pickupPlace);
      mk("en_route", at(m.date, m.ws, -10), driverUser, driver.home);
      mk("arrived_pickup", at(m.date, m.ws, arrivedPickup), driverUser, pickupPlace);
      const boardedId = mk("boarded", at(m.date, m.ws, boardedOffsets[i]!), driverUser, pickupPlace);
      mk("in_transit", at(m.date, m.ws, lastBoard + 1), driverUser, pickupPlace);
      mk("arrived_destination", at(m.date, m.ws, arrivedDest), driverUser, dropPlace);
      const droppedId = mk("dropped", at(m.date, m.ws, dropped), driverUser, dropPlace,
        !outbound && m.isChild ? { handover: { verified: true, guardianId: guardianOf(m.childKey!), demo: true } } : { demo: true });

      tripRows.push({ id: m.id, subscriptionId: m.subId, riderId: m.riderId, serviceDate: m.serviceDate, dayOffset: m.dayOffset, direction: m.dir, windowStart: m.ws, windowEnd: m.we, state: "completed", routePlanId: planId, createdAt: at(addDays(m.date, -7), "00:00") });

      // Notifications only for the most recent school day, to keep the demo inbox readable.
      if (m.date === "2026-11-27") {
        const who = m.isChild ? CHILDREN.find((c) => c.key === m.childKey)!.name.split(" ")[0] : "You";
        const verb = (past: string) => (m.isChild ? `${who} ${past}` : `${past[0]!.toUpperCase()}${past.slice(1)} (you)`);
        for (const uid of m.userIds) {
          noteRows.push({ id: `nt_${boardedId}_${uid}`, userId: uid, tripId: m.id, type: "boarded", title: m.isChild ? `${who} has boarded` : "You are on board", body: `${verb("boarded")} at ${hhmm(at(m.date, m.ws, boardedOffsets[i]!))}. Demo data.`, dedupeKey: `${boardedId}:${uid}`, readAt: at(m.date, m.ws, 60), createdAt: at(m.date, m.ws, boardedOffsets[i]!) });
          noteRows.push({ id: `nt_${droppedId}_${uid}`, userId: uid, tripId: m.id, type: "dropped", title: m.isChild ? `${who} has arrived` : "You have arrived", body: `Trip completed at ${hhmm(at(m.date, m.ws, dropped))}. Demo data.`, dedupeKey: `${droppedId}:${uid}`, readAt: at(m.date, m.ws, 120), createdAt: at(m.date, m.ws, dropped) });
        }
      }
    });

    // Synthetic location pings: three points between each pair of waypoints, plus the final stop.
    let k = 0;
    for (let w = 0; w < waypoints.length - 1; w++) {
      const a = waypoints[w]!;
      const b = waypoints[w + 1]!;
      const ta = Date.parse(a.time);
      const tb = Date.parse(b.time);
      for (const f of [0.25, 0.5, 0.75, 1]) {
        pingRows.push({
          id: `ping_${planId}_${k}`, routePlanId: planId, driverId: `drv_${driver.n}`,
          lat: round6(a.place.lat + (b.place.lat - a.place.lat) * f), lng: round6(a.place.lng + (b.place.lng - a.place.lng) * f),
          simulated: true, recordedAt: new Date(ta + (tb - ta) * f).toISOString(),
        });
        k++;
      }
    }
  }

  // The skipped trip and its credit
  const skipped = drafts.find((d) => d.skipped)!;
  tripRows.push({ id: skipped.id, subscriptionId: skipped.subId, riderId: skipped.riderId, serviceDate: skipped.serviceDate, dayOffset: skipped.dayOffset, direction: skipped.dir, windowStart: skipped.ws, windowEnd: skipped.we, state: "skipped", routePlanId: null, createdAt: at(addDays(skipped.date, -7), "00:00") });

  insertAll(db, s.routePlans, planRows);
  insertAll(db, s.trips, tripRows);
  insertAll(db, s.routeStops, stopRows);
  insertAll(db, s.tripEvents, eventRows);
  insertAll(db, s.locationPings, pingRows);
  insertAll(db, s.notifications, noteRows);

  const myra = CHILDREN.find((c) => c.key === SKIPPED_DEMO.child)!;
  const creditAmount = creditPerTripPaise(myra.pricePaise, 5, 2, PRICING_CONFIG.weeksPerMonth);
  const kabirCredit = creditPerTripPaise(CHILDREN.find((c) => c.key === "kabir")!.pricePaise, 5, 2, PRICING_CONFIG.weeksPerMonth);
  insertAll(db, s.credits, [{
    id: "cr_myra_20261126", subscriptionId: `sub_${myra.key}`, tripId: skipped.id, reason: "Skipped before cut-off (demo policy: 1 trip credit)",
    amountPaise: creditAmount, actorUserId: familyByKey.get(myra.family)!.parentUserId, reversalOf: null, createdAt: at("2026-11-25", "18:00"),
  }]);

  // Invoices: November paid (simulated), December pending with the credit applied.
  const invoiceRows: Insert<typeof s.invoices>[] = [];
  const subs = [...CHILDREN.map((c) => ({ id: `sub_${c.key}`, price: c.pricePaise })), ...EMPLOYEES.map((e) => ({ id: `sub_emp_${e.n}`, price: e.mode === "pool" ? 280000 : 420000 }))];
  for (const sub of subs) {
    invoiceRows.push({ id: `inv_${sub.id}_2026_11`, subscriptionId: sub.id, periodStart: "2026-11-01", periodEnd: "2026-11-30", amountPaise: sub.price, taxPaise: taxOf(sub.price), taxPercent: PRICING_CONFIG.taxPercent, creditsAppliedPaise: 0, status: "paid", simulated: true, paidAt: "2026-11-02T04:30:00.000Z" });
    // December: the credits a plan has earned come off the price, and tax is worked out on what is left.
    const credit = sub.id === `sub_${myra.key}` ? creditAmount : sub.id === "sub_kabir" ? kabirCredit : 0;
    const dec = invoiceTotals(sub.price, credit, PRICING_CONFIG.taxPercent);
    invoiceRows.push({ id: `inv_${sub.id}_2026_12`, subscriptionId: sub.id, periodStart: "2026-12-01", periodEnd: "2026-12-31", amountPaise: sub.price, taxPaise: dec.taxPaise, taxPercent: PRICING_CONFIG.taxPercent, creditsAppliedPaise: dec.creditsPaise, status: "pending", simulated: true, paidAt: null });
  }
  insertAll(db, s.invoices, invoiceRows);

  // Demand edge case (PRD seed data): families just outside the pilot area who asked for a school route, sitting just below what a route needs to open.
  const waitUsers = WAITLIST_SEED.map((w, i): Insert<typeof s.users> => ({ id: `usr_wait_${i + 1}`, phone: `+91900004000${i + 1}`, name: w.name, role: "parent", organisationId: null, createdAt: SEED_CREATED }));
  insertAll(db, s.users, waitUsers);
  insertAll(db, s.waitlistEntries, WAITLIST_SEED.map((w, i): Insert<typeof s.waitlistEntries> => ({
    id: `wl_seed_${i + 1}`, userId: `usr_wait_${i + 1}`, reason: "out_of_area", path: "school", note: w.note, address: w.address, lat: w.lat, lng: w.lng,
    requested: JSON.stringify({ seeded: true }), status: "waiting", createdAt: `2026-11-${String(10 + i * 3).padStart(2, "0")}T06:00:00.000Z`,
  })));

  // Audit trail for seeded facts
  const audit: Insert<typeof s.auditLogs>[] = [
    ...DRIVERS.map((d): Insert<typeof s.auditLogs> => ({ id: `aud_drv_${d.n}_approved`, actorUserId: IDS.ops, action: "driver.approved", entityType: "driver", entityId: `drv_${d.n}`, before: JSON.stringify({ state: "under_review" }), after: JSON.stringify({ state: "approved" }), reason: "Seeded demo approval (not a real verification)", createdAt: "2026-10-15T05:00:00.000Z" })),
    { id: "aud_doc_expired", actorUserId: null, action: "document.expired", entityType: "document", entityId: "doc_drv_5_licence", before: JSON.stringify({ status: "valid" }), after: JSON.stringify({ status: "expired" }), reason: "Licence validity date passed; driver 5 is not assignable", createdAt: "2026-11-29T18:30:00.000Z" },
    { id: "aud_trip_skipped", actorUserId: familyByKey.get(myra.family)!.parentUserId, action: "trip.skipped", entityType: "trip", entityId: skipped.id, before: JSON.stringify({ state: "scheduled" }), after: JSON.stringify({ state: "skipped" }), reason: "Rider skip before cut-off", createdAt: at("2026-11-25", "18:00") },
  ];
  insertAll(db, s.auditLogs, audit);
}

function round6(n: number): number {
  return Math.round(n * 1e6) / 1e6;
}
function hhmm(iso: string): string {
  const d = new Date(Date.parse(iso) + 330 * MIN);
  return d.toISOString().slice(11, 16);
}

function taxOf(paise: number): number {
  return Math.round((paise * PRICING_CONFIG.taxPercent) / 100);
}
