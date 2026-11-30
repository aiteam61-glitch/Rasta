import L from "leaflet";
import { useEffect, useRef } from "react";
import type { LiveRouteView } from "@rasta/shared";
import { routeColour } from "./RoutesMap";

export interface VehiclePosition {
  lat: number;
  lng: number;
  receivedAt: string;
  stale: boolean;
}

interface Props {
  routes: LiveRouteView[];
  positions: Record<string, VehiclePosition>;
  selectedId: string | null;
  onSelect: (id: string) => void;
}

const firstName = (name: string | null) => (name ?? "No driver").split(" ")[0];

/**
 * Today's routes on one map: a line through each route's stops, a marker for each stop, and a vehicle marker for every route that is
 * under way. A vehicle that has gone quiet is drawn faded and labelled "Last known". Straight segments between stops (Demo: no routing service).
 */
export function OpsLiveMap({ routes, positions, selectedId, onSelect }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const lines = useRef<L.LayerGroup | null>(null);
  const vehicles = useRef<L.LayerGroup | null>(null);
  const fitted = useRef(false);
  const onSelectRef = useRef(onSelect);
  useEffect(() => {
    onSelectRef.current = onSelect;
  }, [onSelect]);

  useEffect(() => {
    if (!box.current) return;
    const m = L.map(box.current, { center: [12.945, 77.6165], zoom: 14, scrollWheelZoom: false });
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: "© OpenStreetMap contributors" }).addTo(m);
    lines.current = L.layerGroup().addTo(m);
    vehicles.current = L.layerGroup().addTo(m);
    map.current = m;
    return () => {
      m.remove();
      map.current = null;
      lines.current = null;
      vehicles.current = null;
      fitted.current = false;
    };
  }, []);

  // Routes and stops: redrawn when the routes or the selection change.
  useEffect(() => {
    const m = map.current;
    const g = lines.current;
    if (!m || !g) return;
    g.clearLayers();
    const points: L.LatLngTuple[] = [];
    routes.forEach((r, i) => {
      const colour = routeColour(i);
      const selected = r.routeId === selectedId;
      const line: L.LatLngTuple[] = r.stops.map((s) => [s.lat, s.lng]);
      L.polyline(line, { color: colour, weight: selected ? 6 : 3, opacity: selected || !selectedId ? 0.85 : 0.3, dashArray: r.started ? undefined : "6 6" })
        .on("click", () => onSelectRef.current(r.routeId))
        .addTo(g);
      for (const s of r.stops) {
        points.push([s.lat, s.lng]);
        L.circleMarker([s.lat, s.lng], { radius: 5, color: "#fff", weight: 2, fillColor: colour, fillOpacity: s.done ? 0.35 : 1 })
          .bindTooltip(`${s.stopType === "pickup" ? "Pickup" : "Drop-off"}: ${s.label}${s.done ? " (done)" : ""}`)
          .on("click", () => onSelectRef.current(r.routeId))
          .addTo(g);
      }
    });
    if (!fitted.current && points.length > 0) {
      m.fitBounds(L.latLngBounds(points), { padding: [30, 30], maxZoom: 15 });
      fitted.current = true;
    }
  }, [routes, selectedId]);

  // Vehicles: redrawn on every position update.
  useEffect(() => {
    const g = vehicles.current;
    if (!g) return;
    g.clearLayers();
    routes.forEach((r, i) => {
      const p = positions[r.routeId];
      if (!r.started || !p) return;
      const colour = routeColour(i);
      const label = `🚐 ${firstName(r.driverName)}${p.stale ? " · last known" : ""}`;
      const icon = L.divIcon({
        className: "",
        html: `<div style="background:${colour};color:#fff;padding:3px 8px;border-radius:14px;font:700 12px/1.2 system-ui;border:2px ${p.stale ? "dashed #fde68a" : "solid #fff"};box-shadow:0 1px 5px rgba(0,0,0,.5);white-space:nowrap;opacity:${p.stale ? 0.7 : 1}">${label}</div>`,
        iconSize: [110, 24],
        iconAnchor: [55, 12],
      });
      L.marker([p.lat, p.lng], { icon, zIndexOffset: 1000, title: `${r.driverName ?? "Driver"}, ${r.vehicle}${p.stale ? ", last known position" : ""}` })
        .on("click", () => onSelectRef.current(r.routeId))
        .addTo(g);
    });
  }, [routes, positions]);

  return <div ref={box} className="map-box" style={{ height: 420 }} role="application" aria-label="Map of today's routes and vehicles" />;
}
