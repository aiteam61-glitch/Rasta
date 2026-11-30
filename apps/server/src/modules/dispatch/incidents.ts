import { randomUUID } from "node:crypto";
import type { IncidentKind } from "@rasta/shared";
import type { Db } from "../../db/client.js";
import { incidents } from "../../db/schema.js";

export interface NewIncident {
  /** Pass an id to make creation idempotent (a route can only be given up once). */
  id?: string;
  kind: IncidentKind;
  source: "driver" | "ops_simulated" | "ops_manual";
  severity: "normal" | "high";
  title: string;
  detail: string | null;
  serviceDate: string;
  routeId: string | null;
  driverId: string | null;
  tripIds: string[];
  partnerFleet?: "available" | "unavailable";
  openedByUserId: string | null;
  at: string;
}

/** Records an incident as open. It stays visible in the exception queue until someone closes it with a recorded outcome. */
export function createIncident(db: Db, n: NewIncident): string {
  const id = n.id ?? `inc_${randomUUID()}`;
  db.insert(incidents)
    .values({
      id, kind: n.kind, source: n.source, status: "open", severity: n.severity, title: n.title, detail: n.detail, serviceDate: n.serviceDate, routePlanId: n.routeId,
      driverId: n.driverId, tripIds: JSON.stringify(n.tripIds), recovery: null, attempts: 0, partnerFleet: n.partnerFleet ?? "available",
      openedByUserId: n.openedByUserId, createdAt: n.at, resolvedAt: null, closedAt: null, closedByUserId: null, remedy: null, closeNote: null,
    })
    .onConflictDoNothing()
    .run();
  return id;
}
