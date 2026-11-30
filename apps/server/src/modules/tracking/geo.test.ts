import { describe, expect, it } from "vitest";
import type { LatLng } from "@rasta/shared";
import { densifyPath, distanceMeters, etaMinutes, indexPath, isImpossibleJump, isStale, withinGeofence } from "./geo.js";

/** A point `m` metres east of the origin on the equator. */
const east = (m: number): LatLng => ({ lat: 0, lng: m / 111_195 });
const origin: LatLng = { lat: 0, lng: 0 };

describe("distance and geofence", () => {
  it("measures metres", () => {
    expect(distanceMeters(origin, east(1000))).toBeCloseTo(1000, 0);
  });
  it("treats exactly 100 m as inside the geofence and just over as outside", () => {
    expect(withinGeofence(east(99), origin)).toBe(true);
    expect(withinGeofence(east(100), origin)).toBe(true);
    expect(withinGeofence(east(101), origin)).toBe(false);
  });
  it("accepts a different radius", () => {
    expect(withinGeofence(east(150), origin, 200)).toBe(true);
  });
});

describe("impossible jumps", () => {
  const t0 = 1_000_000;
  it("accepts ordinary driving: 33 m in 3 seconds is 40 km/h", () => {
    expect(isImpossibleJump({ ...origin, atMs: t0 }, { ...east(33), atMs: t0 + 3000 })).toBe(false);
  });
  it("rejects a teleport: 5 km in 3 seconds", () => {
    expect(isImpossibleJump({ ...origin, atMs: t0 }, { ...east(5000), atMs: t0 + 3000 })).toBe(true);
  });
  it("allows a fast but plausible drive and rejects just above the limit", () => {
    expect(isImpossibleJump({ ...origin, atMs: t0 }, { ...east(30 * 3), atMs: t0 + 3000 }, 120)).toBe(false); // 108 km/h
    expect(isImpossibleJump({ ...origin, atMs: t0 }, { ...east(40 * 3), atMs: t0 + 3000 }, 120)).toBe(true); // 144 km/h
  });
  it("does not divide by zero for two messages at the same instant", () => {
    expect(isImpossibleJump({ ...origin, atMs: t0 }, { ...east(5), atMs: t0 })).toBe(false); // 5 m in half a second: 36 km/h
    expect(isImpossibleJump({ ...origin, atMs: t0 }, { ...east(500), atMs: t0 })).toBe(true);
  });
});

describe("staleness", () => {
  it("is not stale at exactly 20 seconds and is stale just after", () => {
    expect(isStale(0, 20_000)).toBe(false);
    expect(isStale(0, 20_001)).toBe(true);
  });
  it("is fresh right after an update", () => {
    expect(isStale(1000, 1500)).toBe(false);
  });
  it("accepts another threshold", () => {
    expect(isStale(0, 6000, 5)).toBe(true);
  });
});

describe("paths", () => {
  it("densify keeps every original point and no segment is longer than the step", () => {
    const pts = [origin, east(500), { lat: 0.0045, lng: east(500).lng }];
    const dense = densifyPath(pts, 60);
    expect(dense[0]).toEqual(pts[0]);
    expect(dense).toContainEqual(pts[1]);
    expect(dense.at(-1)).toEqual(pts[2]);
    for (let i = 1; i < dense.length; i++) expect(distanceMeters(dense[i - 1]!, dense[i]!)).toBeLessThanOrEqual(60.5);
    expect(dense.length).toBeGreaterThan(pts.length);
  });
  it("handles a single point and identical points", () => {
    expect(densifyPath([origin], 60)).toEqual([origin]);
    expect(densifyPath([origin, origin], 60)).toHaveLength(2);
  });
  it("finds the point a distance along a path, clamped to its ends", () => {
    const idx = indexPath([origin, east(100), east(300)]);
    expect(idx.totalMeters).toBeCloseTo(300, 0);
    expect(distanceMeters(idx.at(50), east(50))).toBeLessThan(0.5);
    expect(distanceMeters(idx.at(200), east(200))).toBeLessThan(0.5);
    expect(distanceMeters(idx.at(-5), origin)).toBe(0);
    expect(distanceMeters(idx.at(9999), east(300))).toBeLessThan(0.5);
  });
  it("reports the heading of travel in degrees", () => {
    expect(indexPath([origin, east(100)]).at(10).heading).toBe(90); // due east
    expect(indexPath([origin, { lat: 0.001, lng: 0 }]).at(10).heading).toBe(0); // due north
  });
});

describe("eta", () => {
  it("is at least a minute and scales with distance (straight-line estimate)", () => {
    expect(etaMinutes(10)).toBe(1);
    expect(etaMinutes(3000, 30, 1)).toBe(6);
  });
});
