import { useEffect, useRef, useState } from "react";
import { inServiceArea, type LatLng, type PlacePick, type PlaceResult } from "@rasta/shared";
import { api, ApiError } from "../../../api";
import { MapPicker } from "../../../components/MapPicker";
import { StepFrame } from "../Frame";
import { saved, type StepCtx } from "../types";
import { Field } from "../ui";

interface Located {
  label: string;
  address: string;
  locality: string;
  inServiceArea: boolean;
}

/** Shared by both paths: search, current location or drag the pin, add a gate note, then the service-area check. */
export function AddressStep({ ctx, title }: { ctx: StepCtx; title: string }) {
  const { draft, info, save, back } = ctx;
  const prior = saved<{ place: PlacePick }>(draft, 2)?.place;
  const [place, setPlace] = useState<PlacePick | null>(prior ?? null);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<PlaceResult[]>([]);
  const [gateNote, setGateNote] = useState(prior?.gateNote ?? "");
  const [geoMessage, setGeoMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [waitlisted, setWaitlisted] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const locateSeq = useRef(0);

  const outside = place ? !inServiceArea(place) : false;

  // Debounced search over the seeded places.
  useEffect(() => {
    const q = query.trim();
    if (!q) return;
    let cancelled = false;
    const t = setTimeout(() => {
      api<{ places: PlaceResult[] }>(`/api/onboarding/places?q=${encodeURIComponent(q)}`)
        .then((r) => !cancelled && setResults(r.places))
        .catch((e: unknown) => !cancelled && setError(e instanceof ApiError ? e.message : "Search failed. Try again."));
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [query]);

  const shownResults = query.trim() ? results : [];

  function pickSearchResult(r: PlaceResult) {
    setPlace({ label: r.label, address: r.address, locality: r.locality, lat: r.lat, lng: r.lng, source: "search", seededPlaceId: r.id });
    setQuery("");
    setResults([]);
    setError(null);
    setWaitlisted(false);
  }

  /** Move the pin, then ask the server what is there and whether it is inside the service area. */
  async function pinAt(point: LatLng, source: "gps" | "pin") {
    const seq = ++locateSeq.current;
    setWaitlisted(false);
    setPlace((p) => ({ label: "Finding this spot…", address: "Looking up the address", locality: p?.locality ?? "", ...point, source }));
    try {
      const found = await api<Located>("/api/onboarding/locate", { method: "POST", body: point });
      if (seq !== locateSeq.current) return;
      setPlace({ label: found.label, address: found.address, locality: found.locality, ...point, source });
    } catch (e) {
      if (seq !== locateSeq.current) return;
      setError(e instanceof ApiError ? e.message : "Could not look up that spot.");
    }
  }

  function useMyLocation() {
    setError(null);
    if (!("geolocation" in navigator)) {
      setGeoMessage("This browser can't share your location. Search for your address instead.");
      searchRef.current?.focus();
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setGeoMessage(null);
        void pinAt({ lat: pos.coords.latitude, lng: pos.coords.longitude }, "gps");
      },
      (err) => {
        setGeoMessage(err.code === err.PERMISSION_DENIED ? "Location permission was declined, so please search for your address instead." : "We couldn't work out where you are. Please search for your address instead.");
        searchRef.current?.focus();
      },
      { enableHighAccuracy: true, timeout: 10_000 },
    );
  }

  async function submit() {
    if (!place) return;
    setBusy(true);
    setError(null);
    try {
      if (outside) {
        await api("/api/onboarding/waitlist", { method: "POST", body: { reason: "out_of_area", place: { address: place.address, lat: place.lat, lng: place.lng } } });
        setWaitlisted(true);
        return;
      }
      const r = await save(2, { place: { ...place, gateNote: gateNote.trim() || undefined } });
      if (!r.ok) setError(r.error.message);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Something went wrong. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  if (waitlisted && place) {
    return (
      <StepFrame step={2} total={6} title="You're on the waitlist" subtitle={`We don't have a route near ${place.address} yet.`} primaryLabel="Try a different address" onPrimary={() => { setWaitlisted(false); setPlace(null); }} onBack={back}>
        <section className="card" role="status">
          <p><span className="chip">Waitlist</span></p>
          <p>This is a request, not a confirmed seat. A route opens when enough riders nearby join, and we'll let you know. Your other answers are saved.</p>
        </section>
      </StepFrame>
    );
  }

  return (
    <StepFrame
      step={2}
      total={6}
      title={title}
      subtitle="Search, use your location, or drag the pin to the exact gate."
      error={error}
      busy={busy}
      primaryDisabled={!place}
      primaryLabel={!place ? "Choose a pickup point" : outside ? "Join the waitlist" : "Confirm pickup point"}
      onPrimary={submit}
      onBack={back}
    >
      <Field label="Search for an address or landmark">
        <input ref={searchRef} className="input" type="search" autoComplete="off" placeholder="e.g. Maple Heights community hall" value={query} onChange={(e) => setQuery(e.target.value)} />
      </Field>
      {shownResults.length > 0 && (
        <ul className="results" aria-label="Search results">
          {shownResults.map((r) => (
            <li key={r.id}>
              <button type="button" onClick={() => pickSearchResult(r)}>
                <strong>{r.label}</strong>
                <br />
                <small>{r.address}{r.inServiceArea ? "" : " · outside our pilot area"}</small>
              </button>
            </li>
          ))}
        </ul>
      )}
      {query.trim() && shownResults.length === 0 && <p className="hint">No match in our address list. Try a landmark, or drop the pin on the map.</p>}

      <button type="button" className="btn alt" onClick={useMyLocation}>Use my current location</button>
      {geoMessage && <p role="status" className="hint">ⓘ {geoMessage}</p>}

      <MapPicker center={info.serviceArea.center} radiusKm={info.serviceArea.radiusKm} pin={place ? { lat: place.lat, lng: place.lng } : null} onPin={(p) => void pinAt(p, "pin")} label="Map: tap or drag the pin to your pickup point" />
      <p className="hint">The dashed ring is our pilot service area. Map by OpenStreetMap contributors.</p>

      {place && (
        <section className="card" aria-live="polite">
          <h2>{place.label}</h2>
          <p>{place.address}</p>
          {outside ? (
            <p className="chip urgent" role="status">✖ Outside our pilot area</p>
          ) : (
            <p className="chip ok" role="status">✔ Inside our pilot area</p>
          )}
          {outside && <p className="hint">We can't offer a route here yet. Join the waitlist, or pick another address.</p>}
        </section>
      )}

      <Field label="Gate or landmark note (optional)" hint="For example: blue gate, opposite the temple">
        <input className="input" maxLength={140} value={gateNote} onChange={(e) => setGateNote(e.target.value)} />
      </Field>
    </StepFrame>
  );
}
