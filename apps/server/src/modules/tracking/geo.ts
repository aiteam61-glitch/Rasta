import { GEOFENCE_METERS, MAX_PLAUSIBLE_SPEED_KMPH, STALE_AFTER_SECONDS, haversineKm, type LatLng } from "@rasta/shared";

/** Pure geometry and timing rules for live tracking. */

export const distanceMeters = (a: LatLng, b: LatLng) => haversineKm(a, b) * 1000;

export interface TimedPoint extends LatLng {
  atMs: number;
}

/**
 * True when getting from `prev` to `next` would need more than `maxKmh`. Gaps under half a second are treated as half a
 * second so two near-simultaneous messages do not divide by zero.
 */
export function isImpossibleJump(prev: TimedPoint, next: TimedPoint, maxKmh = MAX_PLAUSIBLE_SPEED_KMPH): boolean {
  const seconds = Math.max((next.atMs - prev.atMs) / 1000, 0.5);
  const kmh = (distanceMeters(prev, next) / 1000 / seconds) * 3600;
  return kmh > maxKmh;
}

/** A position is stale once more than `afterSeconds` have passed since the server last heard from the driver. */
export const isStale = (lastReceivedMs: number, nowMs: number, afterSeconds = STALE_AFTER_SECONDS) => nowMs - lastReceivedMs > afterSeconds * 1000;

export const withinGeofence = (position: LatLng, stop: LatLng, radiusMeters = GEOFENCE_METERS) => distanceMeters(position, stop) <= radiusMeters;

/** Inserts points so no segment is longer than `stepMeters`. The original points are all kept, in order. */
export function densifyPath(points: LatLng[], stepMeters: number): LatLng[] {
  if (points.length < 2) return [...points];
  const out: LatLng[] = [points[0]!];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    const parts = Math.max(1, Math.ceil(distanceMeters(a, b) / stepMeters));
    for (let k = 1; k <= parts; k++) out.push({ lat: a.lat + ((b.lat - a.lat) * k) / parts, lng: a.lng + ((b.lng - a.lng) * k) / parts });
  }
  return out;
}

export interface PathIndex {
  totalMeters: number;
  /** The point `meters` along the path (clamped to its ends) and the heading in degrees there. */
  at: (meters: number) => LatLng & { heading: number };
}

/** Lets a driver (or the simulator) move a given distance along a path. */
export function indexPath(path: LatLng[]): PathIndex {
  const cumulative = [0];
  for (let i = 1; i < path.length; i++) cumulative.push(cumulative[i - 1]! + distanceMeters(path[i - 1]!, path[i]!));
  const total = cumulative.at(-1) ?? 0;
  return {
    totalMeters: total,
    at(meters) {
      if (path.length === 0) throw new Error("Empty path");
      if (path.length === 1 || meters <= 0) return { ...path[0]!, heading: heading(path[0]!, path[1] ?? path[0]!) };
      if (meters >= total) return { ...path.at(-1)!, heading: heading(path.at(-2)!, path.at(-1)!) };
      let i = 1;
      while (cumulative[i]! < meters) i++;
      const a = path[i - 1]!;
      const b = path[i]!;
      const span = cumulative[i]! - cumulative[i - 1]!;
      const f = span === 0 ? 0 : (meters - cumulative[i - 1]!) / span;
      return { lat: a.lat + (b.lat - a.lat) * f, lng: a.lng + (b.lng - a.lng) * f, heading: heading(a, b) };
    },
  };
}

function heading(a: LatLng, b: LatLng): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const y = Math.sin(rad(b.lng - a.lng)) * Math.cos(rad(b.lat));
  const x = Math.cos(rad(a.lat)) * Math.sin(rad(b.lat)) - Math.sin(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.cos(rad(b.lng - a.lng));
  return Math.round(((Math.atan2(y, x) * 180) / Math.PI + 360) % 360);
}

/** Indicative minutes to cover a distance at an assumed speed (Demo: straight-line, no routing service). */
export const etaMinutes = (meters: number, speedKmph = 22, roadFactor = 1.3) => Math.max(1, Math.round(((meters / 1000) * roadFactor * 60) / speedKmph));
