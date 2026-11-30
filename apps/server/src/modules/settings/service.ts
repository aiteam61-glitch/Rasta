import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { DEFAULT_ECONOMICS, PRICING_CONFIG, type BillingConfigInput, type EconomicsAssumptions, type PriceConfigView, type SessionUser } from "@rasta/shared";
import { now } from "../../clock.js";
import type { Db } from "../../db/client.js";
import { appSettings, auditLogs } from "../../db/schema.js";
import { economicsAssumptionsSchema } from "@rasta/shared";
import { HttpError } from "../../http.js";

/** Operations-editable configuration. Anything not saved falls back to the built-in default, so a reset restores the defaults. */

function read<T>(db: Db, key: string): { value: Partial<T>; updatedAt: string | null } {
  const row = db.select().from(appSettings).where(eq(appSettings.key, key)).get();
  if (!row) return { value: {}, updatedAt: null };
  try {
    return { value: JSON.parse(row.value) as Partial<T>, updatedAt: row.updatedAt };
  } catch {
    return { value: {}, updatedAt: null };
  }
}

function write(db: Db, ops: SessionUser, key: string, value: unknown, reason: string): string {
  const at = now().toISOString();
  const json = JSON.stringify(value);
  const before = db.select().from(appSettings).where(eq(appSettings.key, key)).get();
  db.insert(appSettings).values({ key, value: json, updatedAt: at, updatedByUserId: ops.id }).onConflictDoUpdate({ target: appSettings.key, set: { value: json, updatedAt: at, updatedByUserId: ops.id } }).run();
  db.insert(auditLogs).values({
    id: `aud_${randomUUID()}`, actorUserId: ops.id, action: `settings.${key}`, entityType: "settings", entityId: key, before: before?.value ?? null, after: json, reason, createdAt: at,
  }).run();
  return at;
}

// ---- Billing: the editable part of the price config ----------------------------------------------------------------------------------

export function billingSettings(db: Db): { taxPercent: number; taxLabel: string; updatedAt: string | null } {
  const { value, updatedAt } = read<BillingConfigInput>(db, "billing");
  return { taxPercent: value.taxPercent ?? PRICING_CONFIG.taxPercent, taxLabel: value.taxLabel ?? PRICING_CONFIG.taxLabel, updatedAt };
}

export function saveBillingSettings(db: Db, ops: SessionUser, input: BillingConfigInput): PriceConfigView {
  write(db, ops, "billing", input, `Tax line set to ${input.taxPercent}% (${input.taxLabel})`);
  return priceConfigView(db);
}

export function priceConfigView(db: Db): PriceConfigView {
  const b = billingSettings(db);
  return {
    taxPercent: b.taxPercent, taxLabel: b.taxLabel, skipCutoffHours: PRICING_CONFIG.skipCutoffHours, minimumMonthlyPaise: PRICING_CONFIG.minimumMonthlyPaise, weeksPerMonth: PRICING_CONFIG.weeksPerMonth,
    distanceBands: PRICING_CONFIG.distanceBands.map((x) => ({ id: x.id, label: x.label, perTripPaise: x.perTripPaise })), vehicleMultiplier: { ...PRICING_CONFIG.vehicleMultiplier },
    modeMultiplier: { ...PRICING_CONFIG.modeMultiplier }, editable: ["taxPercent", "taxLabel"], updatedAt: b.updatedAt,
    note: "Illustrative placeholder prices, not a real quote. The tax rate is a placeholder: the real GST treatment has to be confirmed with a tax advisor.",
  };
}

// ---- Economics assumptions -------------------------------------------------------------------------------------------------------------

export function economicsAssumptions(db: Db): { assumptions: EconomicsAssumptions; updatedAt: string | null } {
  const { value, updatedAt } = read<EconomicsAssumptions>(db, "economics");
  const d = DEFAULT_ECONOMICS;
  const merged: EconomicsAssumptions = {
    ...d, ...value,
    driverPayoutPerRunPaise: { ...d.driverPayoutPerRunPaise, ...value.driverPayoutPerRunPaise },
    vehicleCostPerRunPaise: { ...d.vehicleCostPerRunPaise, ...value.vehicleCostPerRunPaise },
    fuelPerKmPaise: { ...d.fuelPerKmPaise, ...value.fuelPerKmPaise },
  };
  return { assumptions: merged, updatedAt };
}

export function saveEconomicsAssumptions(db: Db, ops: SessionUser, input: unknown): EconomicsAssumptions {
  const parsed = economicsAssumptionsSchema.safeParse(input);
  if (!parsed.success) throw new HttpError(400, "validation_failed", "Those assumptions can't be used.", parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })));
  write(db, ops, "economics", parsed.data, "Economics assumptions edited (Illustrative)");
  return parsed.data;
}

export function resetEconomicsAssumptions(db: Db, ops: SessionUser): EconomicsAssumptions {
  write(db, ops, "economics", {}, "Economics assumptions reset to the illustrative defaults");
  return economicsAssumptions(db).assumptions;
}
