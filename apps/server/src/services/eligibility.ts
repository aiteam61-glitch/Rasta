import { and, eq } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { documents, drivers, vehicles } from "../db/schema.js";
import { todayIst } from "../clock.js";

const REQUIRED_DRIVER_DOCS = ["licence", "badge"] as const;
const REQUIRED_VEHICLE_DOCS = ["insurance", "permit"] as const;

export interface Eligibility {
  eligible: boolean;
  /** Plain-language reasons the driver cannot be assigned. Empty when eligible. */
  reasons: string[];
}

/**
 * Hard eligibility gate (PRD DSP-08 / 23.1). Reused by the planner and dispatch later.
 * Seeded document states are demo data, not real verification.
 */
export function driverEligibility(db: Db, driverId: string, on: string = todayIst()): Eligibility {
  const driver = db.select().from(drivers).where(eq(drivers.id, driverId)).get();
  if (!driver) return { eligible: false, reasons: ["Driver record not found"] };
  const reasons: string[] = [];
  if (driver.state !== "approved") reasons.push(`Driver status is ${driver.state.replace("_", " ")}`);

  const vehicle = driver.vehicleId ? db.select().from(vehicles).where(eq(vehicles.id, driver.vehicleId)).get() : undefined;
  if (!vehicle) reasons.push("No vehicle paired");
  else if (vehicle.state !== "active") reasons.push(`Vehicle is ${vehicle.state}`);

  const check = (ownerType: "driver" | "vehicle", ownerId: string, required: readonly string[]) => {
    const docs = db.select().from(documents).where(and(eq(documents.ownerType, ownerType), eq(documents.ownerId, ownerId))).all();
    for (const type of required) {
      const doc = docs.find((d) => d.docType === type);
      if (!doc || doc.status === "missing") reasons.push(`${ownerType} ${type} is missing`);
      else if (doc.status !== "valid" || doc.validUntil < on) reasons.push(`${ownerType} ${type} expired on ${doc.validUntil}`);
    }
  };
  check("driver", driver.id, REQUIRED_DRIVER_DOCS);
  if (vehicle) check("vehicle", vehicle.id, REQUIRED_VEHICLE_DOCS);

  return { eligible: reasons.length === 0, reasons };
}
