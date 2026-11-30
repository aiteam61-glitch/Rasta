import { eq } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { guardians } from "../db/schema.js";

/** The accounts to tell about a rider's trip: whoever pays for it, plus a child's guardians who have accounts. Sorted, so results repeat. */
export function recipientsFor(db: Db, riderId: string, ownerUserId: string): string[] {
  const guardianUsers = db.select({ userId: guardians.userId }).from(guardians).where(eq(guardians.childRiderId, riderId)).all().map((g) => g.userId).filter((u): u is string => !!u);
  return [...new Set([ownerUserId, ...guardianUsers])].sort();
}
