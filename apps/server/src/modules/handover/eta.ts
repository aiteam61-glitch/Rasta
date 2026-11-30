import { HANDOVER_CONFIG } from "@rasta/shared";
import { liveNow } from "../../clock.js";
import type { DbHandle } from "../../db/client.js";
import { loadRoute } from "../driver/service.js";
import { withPush } from "../notifications/pipeline.js";
import { remainingToRider } from "../tracking/service.js";
import type { LiveBus } from "../tracking/live-bus.js";
import { issueCodes, tripHandoverInfo } from "./service.js";

/**
 * Called with each accepted driver position. When a child who needs a handover is about 5 minutes from home, their one-time codes are
 * generated and sent to the authorised guardians (the Demo SMS panel). It is safe to call on every position: codes are only issued once.
 */
export function issueCodesWhenClose(handle: DbHandle, bus: LiveBus, where: { routeId: string; lat: number; lng: number }): number {
  const { db, sqlite } = handle;
  const snap = loadRoute(db, where.routeId);
  if (!snap) return 0;
  let sent = 0;
  for (const t of snap.trips) {
    if (t.direction !== "return" || (t.state !== "boarded" && t.state !== "in_transit")) continue;
    if (!tripHandoverInfo(db, t.id)?.required) continue;
    const left = remainingToRider(snap, t, where);
    if (!left || left.minutes > HANDOVER_CONFIG.etaMinutes) continue;
    const at = liveNow().toISOString();
    withPush(bus, () => {
      sent += sqlite.transaction(() => issueCodes(db, t.id, at))();
    });
  }
  return sent;
}
