export interface LatLng {
  lat: number;
  lng: number;
}

/** Pilot service area for the demo: a circle around the seeded neighbourhood. Outside it, users join a waitlist. */
export const SERVICE_AREA = {
  name: "Pilot neighbourhood (demo)",
  center: { lat: 12.945, lng: 77.6165 } as LatLng,
  radiusKm: 2.5,
} as const;

export const LOCALITY_CENTRES: Record<string, LatLng> = {
  "Lakeview Colony": { lat: 12.9352, lng: 77.605 },
  "Maple Heights": { lat: 12.942, lng: 77.618 },
  "Temple Road": { lat: 12.95, lng: 77.61 },
  "Orchard Enclave": { lat: 12.947, lng: 77.626 },
};

export function haversineKm(a: LatLng, b: LatLng): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

export function distanceFromCentreKm(p: LatLng): number {
  return haversineKm(p, SERVICE_AREA.center);
}

export function inServiceArea(p: LatLng): boolean {
  return distanceFromCentreKm(p) <= SERVICE_AREA.radiusKm;
}

/** Nearest seeded locality name for a point inside the service area, or null when outside. */
export function nearestLocality(p: LatLng): string | null {
  if (!inServiceArea(p)) return null;
  let best: string | null = null;
  let bestKm = Infinity;
  for (const [name, c] of Object.entries(LOCALITY_CENTRES)) {
    const km = haversineKm(p, c);
    if (km < bestKm) {
      best = name;
      bestKm = km;
    }
  }
  return best;
}
