import { randomUUID } from "node:crypto";
import { LOCATION_INTERVAL_MS, type DriverRouteView } from "@rasta/shared";
import { indexPath } from "../modules/tracking/geo.js";
import { DriverClient } from "./driver-client.js";

export interface SimOptions {
  apiUrl: string;
  /** Seeded demo driver to sign in as. */
  userId: string;
  routeId?: string;
  /** Time between locations. Real drivers send every 3 to 5 seconds. */
  intervalMs: number;
  /** How fast the vehicle "drives". Also reported to the server. */
  speedKmph: number;
  /** Test hook: metres to move each tick, instead of speed times interval. */
  stepMeters?: number;
  /** Act like the driver too: start the route and confirm arrival, boarding and drop-off at each stop. Off by default. */
  auto: boolean;
  /** How long to wait for a person to start the route in the driver app. */
  waitForStartSeconds: number;
  /** Give up after this long. */
  maxSeconds: number;
  fetchFn?: typeof fetch;
  /** Lets the caller stop the simulation (the CLI does not use it; tests do). */
  signal?: AbortSignal;
  log: (message: string) => void;
}

export const DEFAULT_SIM_OPTIONS: Omit<SimOptions, "apiUrl" | "log"> = {
  userId: "usr_drv_1", intervalMs: LOCATION_INTERVAL_MS, speedKmph: 40, auto: false, waitForStartSeconds: 600, maxSeconds: 3600,
};

export interface SimSummary {
  routeId: string | null;
  ticks: number;
  accepted: number;
  rejected: number;
  actions: string[];
  completed: boolean;
  reason: string;
}

/** Counts as "at the stop" for the automatic driver. The server's own geofence is 100 m; a driver taps once actually there. */
const ARRIVE_WITHIN_METERS = 40;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Drives one route along its cached waypoints, sending a location every `intervalMs` through the same socket event a real driver
 * app uses. By default it only streams the location and leaves arrival, boarding and drop-off to the person in the driver app.
 * With `auto` it also presses those buttons through the driver API. It never writes to a rider screen: riders get what the server broadcasts.
 */
export async function runSimulation(opts: SimOptions): Promise<SimSummary> {
  const { log } = opts;
  const summary: SimSummary = { routeId: null, ticks: 0, accepted: 0, rejected: 0, actions: [], completed: false, reason: "" };
  const client = new DriverClient(opts.apiUrl, opts.fetchFn);
  await client.signIn(opts.userId);
  await client.connect();
  log(`Signed in as ${opts.userId} (Demo) and connected to the live channel.`);
  const deadline = Date.now() + opts.maxSeconds * 1000;

  try {
    const find = async (): Promise<DriverRouteView | undefined> => {
      const { routes } = await client.routes();
      return opts.routeId ? routes.find((r) => r.id === opts.routeId) : routes.find((r) => r.started && !r.completed) ?? routes.find((r) => !r.completed && r.pickupDate === routes[0]?.pickupDate);
    };
    let view = await find();
    if (!view) {
      summary.reason = "No route to drive. Ask operations to run the planner, then try again.";
      log(summary.reason);
      return summary;
    }
    const routeId = view.id;
    summary.routeId = routeId;
    log(`Route ${routeId}: ${view.direction}, ${view.stops.length} stops.`);

    const refresh = async () => {
      const { routes } = await client.routes();
      view = routes.find((r) => r.id === routeId) ?? view;
      return view!;
    };

    if (!view.started) {
      if (opts.auto) {
        const r = await client.act(routeId, { action: "start", idempotencyKey: randomUUID() });
        view = r.route;
        summary.actions.push("start");
        log("Started the route (auto mode).");
      } else {
        log("Waiting for the driver to press Start route in the driver app…");
        const until = Date.now() + opts.waitForStartSeconds * 1000;
        while (!(await refresh()).started) {
          if (Date.now() > until || Date.now() > deadline || opts.signal?.aborted) {
            summary.reason = "The route was not started in time.";
            return summary;
          }
          await sleep(Math.min(2000, Math.max(opts.intervalMs, 50)));
        }
      }
    }

    const path = indexPath(await client.waypoints(routeId));
    const step = opts.stepMeters ?? ((opts.speedKmph * 1000) / 3600) * (opts.intervalMs / 1000);
    let distance = 0;
    log(`Driving ${Math.round(path.totalMeters)} m at about ${opts.speedKmph} km/h, a location every ${opts.intervalMs / 1000} s (Demo: simulated GPS).`);

    let waitingForHandover = false;
    // The automatic driver: at a stop, do what the driver app's big button would do, until the next stop is somewhere else.
    const actAtStop = async (here: { lat: number; lng: number }): Promise<boolean> => {
      let acted = false;
      let stopSeq: number | null = null;
      for (let guard = 0; guard < 20; guard++) {
        const v = await refresh();
        const n = v.next;
        if (v.completed || !n?.primary || n.primary.action === "start") break;
        if (n.primary.action === "arrive" && (n.distanceMeters === null || n.distanceMeters > ARRIVE_WITHIN_METERS)) break;
        if (stopSeq !== null && n.stopSeq !== stopSeq) break;
        stopSeq = n.stopSeq;
        const a = n.primary.action;
        try {
          await client.act(routeId, { action: a, tripIds: n.primary.tripIds, idempotencyKey: randomUUID(), location: here });
        } catch (e) {
          // A home drop-off needs a guardian's code. The simulator is a driver client and cannot read a family's SMS, so it waits for a person.
          if (/handover/i.test(String(e))) {
            if (!waitingForHandover) log("At a home drop-off: the guardian handover has to be done in the driver app. The simulator cannot read a family's SMS, so it waits here.");
            waitingForHandover = true;
            break;
          }
          throw e;
        }
        summary.actions.push(a);
        log(`${n.title}: ${n.primary.label}`);
        acted = true;
      }
      return acted;
    };

    // Without --auto a person is the driver: the vehicle waits at a stop until they have finished there, then moves on.
    let near = false; // within the geofence of the next stop
    let holding = false; // at the stop, with something left for the driver to do
    for (let tick = 0; Date.now() < deadline && !opts.signal?.aborted; tick++) {
      const p = path.at(distance);
      const ack = await client.sendLocation({ lat: p.lat, lng: p.lng, heading: p.heading, speedKmph: Math.min(opts.speedKmph, 300), accuracy: 5, recordedAt: new Date().toISOString(), source: "simulator" });
      summary.ticks++;
      if (ack.ok) summary.accepted++;
      else {
        summary.rejected++;
        log(`Location rejected: ${ack.code}: ${ack.message}`);
        if (ack.code === "no_active_route") {
          summary.completed = (await refresh()).completed;
          summary.reason = summary.completed ? "Route finished." : "The route is no longer active.";
          break;
        }
      }

      // Look at the route when the server says we are near a stop, and now and then to notice that it has finished.
      if (ack.ok && (ack.geofence || near || tick % 10 === 9)) {
        const v = await refresh();
        const dist = v.next?.distanceMeters ?? null;
        near = dist !== null && dist <= 100;
        if (dist === null || dist > ARRIVE_WITHIN_METERS) waitingForHandover = false;
        holding = (!opts.auto || waitingForHandover) && dist !== null && dist <= ARRIVE_WITHIN_METERS;
        if (v.completed) {
          summary.completed = true;
          summary.reason = "Route finished.";
          break;
        }
        if (opts.auto && ack.geofence) {
          if (await actAtStop(p)) {
            // The last drop-off may have finished the route: stop here rather than send a position the server would refuse.
            if (view?.completed) {
              summary.completed = true;
              summary.reason = "Route finished.";
              break;
            }
            continue; // stay put this tick, like a real stop
          }
        }
      }
      if (!holding) distance = Math.min(distance + step, path.totalMeters);
      await sleep(opts.intervalMs);
    }
    if (!summary.reason) summary.reason = opts.signal?.aborted ? "Stopped." : "Stopped after the time limit.";
    return summary;
  } finally {
    client.close();
  }
}
