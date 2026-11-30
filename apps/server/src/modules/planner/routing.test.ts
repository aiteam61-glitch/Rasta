import { describe, expect, it } from "vitest";
import type { LatLng } from "@rasta/shared";
import { cachedTravel, matrixKey, nearestNeighbour, orderStops, pathCost, straightLineTravel, twoOpt } from "./routing.js";

const travel = straightLineTravel({ speedKmph: 30, roadFactor: 1 });
/** A point `km` east of the origin on the equator. */
const east = (km: number): LatLng => ({ lat: 0, lng: km / ((6371 * Math.PI) / 180) });
const north = (km: number): LatLng => ({ lat: km / ((6371 * Math.PI) / 180), lng: 0 });
const origin: LatLng = { lat: 0, lng: 0 };

describe("travel time", () => {
  it("is straight-line distance times the road factor, over the assumed speed", () => {
    expect(straightLineTravel({ speedKmph: 30, roadFactor: 1 })(origin, east(15))).toBeCloseTo(30, 5); // 15 km at 30 km/h
    expect(straightLineTravel({ speedKmph: 30, roadFactor: 1.3 })(origin, east(15))).toBeCloseTo(39, 5);
    expect(travel(origin, origin)).toBe(0);
  });

  it("uses a cached matrix entry when there is one and falls back to the straight line when there is not", () => {
    const a = east(1);
    const b = east(3);
    const cached = cachedTravel({ [matrixKey(a, b)]: 99 }, travel);
    expect(cached(a, b)).toBe(99);
    expect(cached(b, a)).toBeCloseTo(travel(b, a), 9); // not in the matrix
  });
});

describe("stop ordering", () => {
  it("nearest-neighbour visits the closest stop first", () => {
    const stops = [east(5), east(1), east(3)];
    expect(nearestNeighbour(origin, stops, travel)).toEqual([1, 2, 0]);
  });

  it("breaks ties by index so results are repeatable", () => {
    const stops = [north(2), east(2)]; // equally far from the origin
    expect(nearestNeighbour(origin, stops, travel)[0]).toBe(0);
  });

  it("handles no stops and one stop", () => {
    expect(orderStops(origin, [], east(1), travel)).toMatchObject({ order: [] });
    expect(orderStops(origin, [east(2)], east(4), travel).order).toEqual([0]);
  });

  it("2-opt never makes a route longer and sometimes shortens it", () => {
    // Deterministic pseudo-random point sets.
    let seed = 7;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648) * 10;
    let improvedOnce = false;
    for (let n = 0; n < 200; n++) {
      const stops: LatLng[] = Array.from({ length: 6 }, () => ({ lat: rnd() / 111, lng: rnd() / 111 }));
      const end: LatLng = { lat: rnd() / 111, lng: rnd() / 111 };
      const nn = nearestNeighbour(origin, stops, travel);
      const nnCost = pathCost(origin, nn.map((i) => stops[i]!), end, travel);
      const opt = twoOpt(nn, origin, stops, end, travel);
      const optCost = pathCost(origin, opt.map((i) => stops[i]!), end, travel);
      expect(optCost).toBeLessThanOrEqual(nnCost + 1e-9);
      expect([...opt].sort()).toEqual([...nn].sort()); // same stops, only reordered
      if (optCost < nnCost - 1e-6) improvedOnce = true;
    }
    expect(improvedOnce).toBe(true);
  });

  it("reports what 2-opt gained over nearest-neighbour alone", () => {
    const stops = [east(1), east(9), east(2), east(8), east(3)];
    const r = orderStops(origin, stops, east(10), travel);
    expect(r.cost).toBeLessThanOrEqual(r.nearestNeighbourCost + 1e-9);
  });

  it("plans towards a fixed end: the stop nearest the destination comes last", () => {
    const stops = [east(8), east(2), east(5)];
    const r = orderStops(origin, stops, east(10), travel);
    expect(r.order).toEqual([1, 2, 0]);
  });
});
