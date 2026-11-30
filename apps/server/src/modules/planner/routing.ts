import { haversineKm, type LatLng } from "@rasta/shared";

/** Travel time in minutes between two points. */
export type TravelFn = (a: LatLng, b: LatLng) => number;

/** Straight-line distance, scaled to roads, divided by an assumed speed. Used when no routing service or cached matrix is available. */
export function straightLineTravel(opts: { speedKmph: number; roadFactor: number }): TravelFn {
  return (a, b) => (haversineKm(a, b) * opts.roadFactor * 60) / opts.speedKmph;
}

/** A cached travel-time matrix: minutes between two points, keyed by their rounded coordinates. */
export type TravelMatrix = Record<string, number>;

export const matrixKey = (a: LatLng, b: LatLng) => `${a.lat.toFixed(5)},${a.lng.toFixed(5)}>${b.lat.toFixed(5)},${b.lng.toFixed(5)}`;

/** Uses the cached matrix when it has the pair, otherwise falls back, so a missing entry never breaks planning. */
export function cachedTravel(matrix: TravelMatrix, fallback: TravelFn): TravelFn {
  return (a, b) => matrix[matrixKey(a, b)] ?? fallback(a, b);
}

/** Total travel time along start, each stop in order, then the optional end. */
export function pathCost(start: LatLng, stops: LatLng[], end: LatLng | null, travel: TravelFn): number {
  let cost = 0;
  let at = start;
  for (const s of stops) {
    cost += travel(at, s);
    at = s;
  }
  if (end) cost += travel(at, end);
  return cost;
}

/** Visits the closest unvisited stop each time. Ties go to the lower index so the result is repeatable. Returns indexes into `stops`. */
export function nearestNeighbour(start: LatLng, stops: LatLng[], travel: TravelFn): number[] {
  const left = stops.map((_, i) => i);
  const order: number[] = [];
  let at = start;
  while (left.length > 0) {
    let best = 0;
    for (let k = 1; k < left.length; k++) if (travel(at, stops[left[k]!]!) < travel(at, stops[left[best]!]!) - 1e-12) best = k;
    const [pick] = left.splice(best, 1);
    order.push(pick!);
    at = stops[pick!]!;
  }
  return order;
}

/** Repeatedly reverses a stretch of the route while that shortens it, until no reversal helps. */
export function twoOpt(order: number[], start: LatLng, stops: LatLng[], end: LatLng | null, travel: TravelFn): number[] {
  const cost = (o: number[]) => pathCost(start, o.map((i) => stops[i]!), end, travel);
  let best = [...order];
  let bestCost = cost(best);
  for (let pass = 0; pass < 50; pass++) {
    let improved = false;
    for (let i = 0; i < best.length - 1; i++) {
      for (let j = i + 1; j < best.length; j++) {
        const candidate = [...best.slice(0, i), ...best.slice(i, j + 1).reverse(), ...best.slice(j + 1)];
        const c = cost(candidate);
        if (c < bestCost - 1e-9) {
          best = candidate;
          bestCost = c;
          improved = true;
        }
      }
    }
    if (!improved) break;
  }
  return best;
}

export interface OrderedStops {
  /** Indexes into the stops passed in, in visiting order. */
  order: number[];
  cost: number;
  /** Cost of nearest-neighbour alone, to show what 2-opt gained. */
  nearestNeighbourCost: number;
}

/**
 * Orders stops from a fixed start (and, optionally, towards a fixed end): nearest-neighbour first, then 2-opt.
 * With zero or one stop there is nothing to order.
 */
export function orderStops(start: LatLng, stops: LatLng[], end: LatLng | null, travel: TravelFn): OrderedStops {
  const nn = nearestNeighbour(start, stops, travel);
  const nnCost = pathCost(start, nn.map((i) => stops[i]!), end, travel);
  const improved = stops.length > 2 ? twoOpt(nn, start, stops, end, travel) : nn;
  return { order: improved, cost: pathCost(start, improved.map((i) => stops[i]!), end, travel), nearestNeighbourCost: nnCost };
}
