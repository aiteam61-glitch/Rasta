import L from "leaflet";
import { useEffect, useRef } from "react";
import type { LatLng } from "@rasta/shared";

interface Props {
  /** Where the map starts and what the service-area ring is drawn around. */
  center: LatLng;
  radiusKm: number;
  pin: LatLng | null;
  onPin: (p: LatLng) => void;
  label: string;
}

const pinIcon = L.divIcon({ className: "", html: '<div class="pin"></div>', iconSize: [30, 30], iconAnchor: [15, 30] });

/**
 * Leaflet map on OpenStreetMap tiles with a draggable pin and the pilot service area ring.
 * Tiles need network access; the pin, the ring and every text control work without it.
 */
export function MapPicker({ center, radiusKm, pin, onPin, label }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const marker = useRef<L.Marker | null>(null);
  const onPinRef = useRef(onPin);
  // Keep the latest callback reachable from Leaflet's event handlers without re-creating the map.
  useEffect(() => {
    onPinRef.current = onPin;
  }, [onPin]);

  useEffect(() => {
    if (!box.current) return;
    const m = L.map(box.current, { center: [center.lat, center.lng], zoom: 13, scrollWheelZoom: false });
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: "© OpenStreetMap contributors" }).addTo(m);
    L.circle([center.lat, center.lng], { radius: radiusKm * 1000, color: "#0f766e", weight: 2, fillColor: "#0f766e", fillOpacity: 0.06, dashArray: "6 6" }).addTo(m);
    m.on("click", (e: L.LeafletMouseEvent) => onPinRef.current({ lat: e.latlng.lat, lng: e.latlng.lng }));
    map.current = m;
    return () => {
      m.remove();
      map.current = null;
      marker.current = null;
    };
  }, [center.lat, center.lng, radiusKm]);

  useEffect(() => {
    const m = map.current;
    if (!m) return;
    if (!pin) {
      marker.current?.remove();
      marker.current = null;
      return;
    }
    if (!marker.current) {
      const mk = L.marker([pin.lat, pin.lng], { draggable: true, icon: pinIcon, keyboard: true, title: "Pickup pin: drag to the exact gate" }).addTo(m);
      mk.on("dragend", () => {
        const p = mk.getLatLng();
        onPinRef.current({ lat: p.lat, lng: p.lng });
      });
      marker.current = mk;
    } else {
      const cur = marker.current.getLatLng();
      if (cur.lat !== pin.lat || cur.lng !== pin.lng) marker.current.setLatLng([pin.lat, pin.lng]);
    }
    // Zoom in to street level when a pin is placed, but never zoom back out while the user is adjusting it.
    m.setView([pin.lat, pin.lng], Math.max(m.getZoom(), 15));
  }, [pin]);

  return <div ref={box} className="map-box" role="application" aria-label={label} />;
}
