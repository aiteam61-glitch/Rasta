import { eq, inArray } from "drizzle-orm";
import type { SessionUser } from "@rasta/shared";
import type { Db } from "../db/client.js";
import { children, drivers, guardians, places, riders, subscriptions, vehicles } from "../db/schema.js";
import { driverEligibility } from "./eligibility.js";

/**
 * Relationship-scoped reads. A rider account only ever gets riders it is linked to: children it is a guardian of,
 * and its own adult rider profile. Role checks happen in middleware; this enforces the relationship so a valid role
 * is never enough on its own.
 */
export function riderIdsForUser(db: Db, user: SessionUser): string[] {
  if (user.role !== "parent" && user.role !== "adult") return [];
  const guarded = db.select({ id: guardians.childRiderId }).from(guardians).where(eq(guardians.userId, user.id)).all().map((r) => r.id);
  const own = db.select({ id: riders.id }).from(riders).where(eq(riders.userId, user.id)).all().map((r) => r.id);
  return [...new Set([...guarded, ...own])];
}

export function canViewRider(db: Db, user: SessionUser, riderId: string): boolean {
  return riderIdsForUser(db, user).includes(riderId);
}

export function listRidersForUser(db: Db, user: SessionUser) {
  const ids = riderIdsForUser(db, user);
  if (ids.length === 0) return [];
  const rows = db
    .select({ id: riders.id, name: riders.name, kind: riders.kind, grade: children.grade, homeLabel: places.label, homeLocality: places.locality })
    .from(riders)
    .leftJoin(children, eq(children.riderId, riders.id))
    .leftJoin(places, eq(places.id, riders.homePlaceId))
    .where(inArray(riders.id, ids))
    .orderBy(riders.name)
    .all();
  const subs = db.select().from(subscriptions).where(inArray(subscriptions.riderId, ids)).all();
  return rows.map((r) => ({
    ...r,
    subscriptions: subs
      .filter((s) => s.riderId === r.id)
      .map((s) => ({
        id: s.id, plan: s.plan, state: s.state, mode: s.mode,
        outbound: `${s.outboundStart}-${s.outboundEnd}`,
        return: s.returnStart && s.returnEnd ? `${s.returnStart}-${s.returnEnd}` : null,
        monthlyPricePaise: s.monthlyPricePaise,
      })),
  }));
}

/** A driver sees only their own record: no rider data at all at this stage. */
export function getDriverForUser(db: Db, user: SessionUser) {
  const driver = db.select().from(drivers).where(eq(drivers.userId, user.id)).get();
  if (!driver) return null;
  const vehicle = driver.vehicleId ? db.select().from(vehicles).where(eq(vehicles.id, driver.vehicleId)).get() : null;
  return {
    id: driver.id,
    name: driver.name,
    state: driver.state,
    isStandby: driver.isStandby,
    vehicle: vehicle ? { type: vehicle.type, capacity: vehicle.capacity, registration: vehicle.registration, state: vehicle.state } : null,
    eligibility: driverEligibility(db, driver.id),
  };
}
