import L from "leaflet";
import { useEffect, useRef } from "react";
import type { PlannedRouteView } from "@rasta/shared";

/** Route colours. Every marker also carries its route number, so colour is never the only cue. */
export const ROUTE_COLOURS = ["#0f766e", "#b45309", "#4338ca", "#be123c", "#0369a1", "#4d7c0f", "#a21caf", "#475569"];
export const routeColour = (index: number) => ROUTE_COLOURS[index % ROUTE_COLOURS.length]!;

const ist = (iso: string) => new Date(Date.parse(iso) + 330 * 60_000).toISOString().slice(11, 16);

interface Props {
  routes: PlannedRouteView[];
  selectedId: string | null;
  onSelect: (id: string) => void;
}

/**
 * The planned routes on OpenStreetMap: a line through each route's stops and a numbered marker per stop.
 * Lines are straight segments between stops (Demo: no routing service), not road geometry.
 */
export function RoutesMap({ routes, selectedId, onSelect }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const layer = useRef<L.LayerGroup | null>(null);
  const onSelectRef = useRef(onSelect);
  useEffect(() => {
    onSelectRef.current = onSelect;
  }, [onSelect]);

  useEffect(() => {
    if (!box.current) return;
    const m = L.map(box.current, { center: [12.945, 77.6165], zoom: 14, scrollWheelZoom: false });
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: "© OpenStreetMap contributors" }).addTo(m);
    layer.current = L.layerGroup().addTo(m);
    map.current = m;
    return () => {
      m.remove();
      map.current = null;
      layer.current = null;
    };
  }, []);

  useEffect(() => {
    const m = map.current;
    const g = layer.current;
    if (!m || !g) return;
    g.clearLayers();
    const points: L.LatLngTuple[] = [];
    routes.forEach((r, i) => {
      const colour = routeColour(i);
      const selected = r.id === selectedId;
      const line: L.LatLngTuple[] = r.stops.map((s) => [s.lat, s.lng]);
      L.polyline(line, { color: colour, weight: selected ? 6 : 3, opacity: selected || !selectedId ? 0.9 : 0.35, dashArray: r.direction === "return" ? "8 6" : undefined })
        .on("click", () => onSelectRef.current(r.id))
        .addTo(g);
      r.stops.forEach((s) => {
        points.push([s.lat, s.lng]);
        const shape = s.kind === "destination" ? "border-radius:4px" : "border-radius:50%";
        const icon = L.divIcon({
          className: "",
          html: `<div style="${shape};background:${colour};color:#fff;width:24px;height:24px;display:grid;place-items:center;font:700 12px/1 system-ui;border:2px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,.45)">${i + 1}</div>`,
          iconSize: [24, 24],
          iconAnchor: [12, 12],
        });
        L.marker([s.lat, s.lng], { icon, title: `Route ${i + 1}, stop ${s.seq + 1}: ${s.riderName ?? s.label}` })
          .bindPopup(`<strong>Route ${i + 1}</strong> · stop ${s.seq + 1}<br>${s.stopType === "pickup" ? "Pickup" : "Drop-off"}: ${s.riderName ?? s.label}<br>${ist(s.plannedTime)} IST`)
          .on("click", () => onSelectRef.current(r.id))
          .addTo(g);
      });
    });
    if (points.length > 0) m.fitBounds(L.latLngBounds(points), { padding: [30, 30], maxZoom: 16 });
  }, [routes, selectedId]);

  return <div ref={box} className="map-box" style={{ height: 380 }} role="application" aria-label="Map of the planned routes" />;
}
