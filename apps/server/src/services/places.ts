import { and, eq, or, sql } from "drizzle-orm";
import {
  distanceFromCentreKm, haversineKm, inServiceArea, nearestLocality,
  type OrganisationResult, type PlaceResult,
} from "@rasta/shared";
import type { Db } from "../db/client.js";
import { organisations, places } from "../db/schema.js";

const toResult = (p: typeof places.$inferSelect): PlaceResult => ({
  id: p.id, label: p.label, address: p.address, locality: p.locality, lat: p.lat, lng: p.lng, inServiceArea: inServiceArea(p),
});

/** Escape LIKE wildcards so user input is matched literally. */
const escapeLike = (q: string) => q.replace(/[\\%_]/g, (c) => `\\${c}`);

/** Search the seeded public places. Private homes are never searchable. */
export function searchPlaces(db: Db, q: string): PlaceResult[] {
  const term = q.trim();
  const rows = db
    .select()
    .from(places)
    .where(
      term
        ? and(eq(places.searchable, true), or(sql`${places.label} LIKE ${`%${escapeLike(term)}%`} ESCAPE '\\'`, sql`${places.address} LIKE ${`%${escapeLike(term)}%`} ESCAPE '\\'`, sql`${places.locality} LIKE ${`%${escapeLike(term)}%`} ESCAPE '\\'`))
        : eq(places.searchable, true),
    )
    .orderBy(places.label)
    .limit(8)
    .all();
  return rows.map(toResult);
}

export interface Located {
  label: string;
  address: string;
  locality: string;
  inServiceArea: boolean;
  distanceFromCentreKm: number;
}

/** Turn a pin or GPS point into a label and run the service-area check. Uses seeded places, no live geocoder. */
export function locate(db: Db, lat: number, lng: number): Located {
  const point = { lat, lng };
  const inside = inServiceArea(point);
  const dist = Math.round(distanceFromCentreKm(point) * 10) / 10;
  const near = db.select().from(places).where(eq(places.searchable, true)).all()
    .map((p) => ({ p, km: haversineKm(point, p) }))
    .sort((a, b) => a.km - b.km)[0];
  if (near && near.km <= 0.12) {
    return { label: near.p.label, address: near.p.address, locality: near.p.locality, inServiceArea: inside, distanceFromCentreKm: dist };
  }
  if (inside) {
    const locality = nearestLocality(point)!;
    return { label: `Pinned location near ${locality}`, address: `Dropped pin, ${locality} (${lat.toFixed(4)}, ${lng.toFixed(4)})`, locality, inServiceArea: true, distanceFromCentreKm: dist };
  }
  return { label: "Pinned location outside the pilot area", address: `Dropped pin (${lat.toFixed(4)}, ${lng.toFixed(4)})`, locality: "Outside the pilot area", inServiceArea: false, distanceFromCentreKm: dist };
}

function orgResult(row: { id: string; name: string; type: "school" | "company"; place: typeof places.$inferSelect | null }): OrganisationResult {
  return { id: row.id, name: row.name, type: row.type, site: row.place ? { label: row.place.label, address: row.place.address, lat: row.place.lat, lng: row.place.lng } : null };
}

/** Schools or employers by name. For companies an exact HR join code also matches. */
export function searchOrganisations(db: Db, type: "school" | "company", q: string): OrganisationResult[] {
  const term = q.trim();
  const rows = db
    .select({ id: organisations.id, name: organisations.name, type: organisations.type, place: places })
    .from(organisations)
    .leftJoin(places, eq(places.id, organisations.placeId))
    .where(
      term
        ? and(eq(organisations.type, type), or(sql`${organisations.name} LIKE ${`%${escapeLike(term)}%`} ESCAPE '\\'`, sql`upper(${organisations.joinCode}) = ${term.toUpperCase()}`))
        : eq(organisations.type, type),
    )
    .orderBy(organisations.name)
    .limit(10)
    .all();
  return rows.map(orgResult);
}

export function getOrganisation(db: Db, id: string): OrganisationResult | null {
  const row = db
    .select({ id: organisations.id, name: organisations.name, type: organisations.type, place: places })
    .from(organisations)
    .leftJoin(places, eq(places.id, organisations.placeId))
    .where(eq(organisations.id, id))
    .get();
  return row ? orgResult(row) : null;
}
