import L from "leaflet";
import { useEffect, useRef } from "react";
import type { TripPlace } from "@rasta/shared";

interface Props {
  pickup: TripPlace | null;
  destination: TripPlace | null;
  /** The vehicle's latest position, or null when none has been shared. */
  vehicle: { lat: number; lng: number } | null;
  /** True once the position is older than 20 seconds: the marker is drawn faded and dashed, not as live. */
  stale: boolean;
}

/** How long the marker takes to glide to a new position. A little under the 3 s between updates, so it keeps moving. */
const GLIDE_MS = 2500;

const prefersReducedMotion = () => typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;

function pin(text: string, bg: string, shape: "round" | "square") {
  return L.divIcon({
    className: "",
    html: `<div style="background:${bg};color:#fff;min-width:28px;height:28px;padding:0 6px;display:grid;place-items:center;font:700 12px/1 system-ui;border:2px solid #fff;border-radius:${shape === "round" ? "14px" : "6px"};box-shadow:0 1px 5px rgba(0,0,0,.45)">${text}</div>`,
    iconSize: [28, 28],
    iconAnchor: [14, 14],
  });
}

const vehicleIcon = (stale: boolean) =>
  L.divIcon({
    className: "",
    html: `<div style="background:#f59e0b;color:#0f172a;height:36px;padding:0 10px;display:flex;align-items:center;gap:4px;font:700 13px/1 system-ui;border:3px ${stale ? "dashed #475569" : "solid #fff"};border-radius:18px;box-shadow:0 2px 8px rgba(0,0,0,.5);opacity:${stale ? 0.65 : 1};white-space:nowrap"><span aria-hidden="true">🚐</span>${stale ? "Last known" : "Driver"}</div>`,
    iconSize: [96, 36],
    iconAnchor: [48, 18],
  });

/**
 * A full-bleed OpenStreetMap showing this rider's own pickup and destination and the vehicle. The vehicle glides between the
 * positions the server sends (requestAnimationFrame), unless the person has asked their device to reduce motion.
 */
export function LiveMap({ pickup, destination, vehicle, stale }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const places = useRef<L.LayerGroup | null>(null);
  const marker = useRef<L.Marker | null>(null);
  const shown = useRef<{ lat: number; lng: number } | null>(null);
  const frame = useRef(0);
  const fitted = useRef(false);

  useEffect(() => {
    if (!box.current) return;
    const m = L.map(box.current, { center: [12.945, 77.6165], zoom: 14, zoomControl: false, attributionControl: true });
    L.control.zoom({ position: "topright" }).addTo(m);
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: "© OpenStreetMap contributors" }).addTo(m);
    places.current = L.layerGroup().addTo(m);
    map.current = m;
    return () => {
      cancelAnimationFrame(frame.current);
      m.remove();
      map.current = null;
      places.current = null;
      marker.current = null;
      shown.current = null;
      fitted.current = false;
    };
  }, []);

  // This rider's own two ends of the journey.
  useEffect(() => {
    const g = places.current;
    if (!g) return;
    g.clearLayers();
    if (pickup) L.marker([pickup.lat, pickup.lng], { icon: pin("Pickup", "#0f766e", "round"), title: `Pickup: ${pickup.label}` }).addTo(g);
    if (destination) L.marker([destination.lat, destination.lng], { icon: pin("Drop-off", "#4338ca", "square"), title: `Drop-off: ${destination.label}` }).addTo(g);
    if (!fitted.current && !vehicle) {
      const pts = [pickup, destination].filter((p): p is TripPlace => !!p).map((p): L.LatLngTuple => [p.lat, p.lng]);
      if (pts.length > 0) {
        map.current?.fitBounds(L.latLngBounds(pts), { padding: [40, 40], maxZoom: 16 });
        fitted.current = true;
      }
    }
  }, [pickup, destination, vehicle]);

  // The vehicle, gliding to each new position.
  useEffect(() => {
    const m = map.current;
    if (!m) return;
    if (!vehicle) {
      cancelAnimationFrame(frame.current);
      marker.current?.remove();
      marker.current = null;
      shown.current = null;
      return;
    }
    if (!marker.current) {
      marker.current = L.marker([vehicle.lat, vehicle.lng], { icon: vehicleIcon(stale), title: "Driver's vehicle", zIndexOffset: 1000 }).addTo(m);
      shown.current = { lat: vehicle.lat, lng: vehicle.lng };
      const pts: L.LatLngTuple[] = [[vehicle.lat, vehicle.lng]];
      if (pickup) pts.push([pickup.lat, pickup.lng]);
      if (destination) pts.push([destination.lat, destination.lng]);
      m.fitBounds(L.latLngBounds(pts), { padding: [50, 50], maxZoom: 16 });
      fitted.current = true;
      return;
    }
    marker.current.setIcon(vehicleIcon(stale));
    const from = shown.current ?? vehicle;
    const to = vehicle;
    cancelAnimationFrame(frame.current);
    const place = (lat: number, lng: number) => {
      shown.current = { lat, lng };
      marker.current?.setLatLng([lat, lng]);
    };
    if (prefersReducedMotion() || (from.lat === to.lat && from.lng === to.lng)) {
      place(to.lat, to.lng);
    } else {
      const t0 = performance.now();
      const step = (t: number) => {
        const k = Math.min(1, (t - t0) / GLIDE_MS);
        place(from.lat + (to.lat - from.lat) * k, from.lng + (to.lng - from.lng) * k);
        if (k < 1) frame.current = requestAnimationFrame(step);
      };
      frame.current = requestAnimationFrame(step);
    }
    // Keep the vehicle in view without fighting the person if they have panned the map around.
    if (!m.getBounds().pad(-0.1).contains([to.lat, to.lng])) m.panTo([to.lat, to.lng], { animate: !prefersReducedMotion() });
  }, [vehicle, stale, pickup, destination]);

  return <div ref={box} className="trip-map" role="application" aria-label="Live map of your ride" />;
}
