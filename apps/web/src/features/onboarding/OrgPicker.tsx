import { useEffect, useState } from "react";
import type { OrganisationResult } from "@rasta/shared";
import { api, ApiError } from "../../api";
import { DemoBadge } from "../../components/DemoBadge";
import { Field } from "./ui";

interface Props {
  type: "school" | "company";
  value: OrganisationResult | null;
  onChange: (o: OrganisationResult | null) => void;
  label: string;
  placeholder: string;
  error?: string | undefined;
  /** Shown as a Demo-labelled hint next to the search, e.g. the seeded HR code. */
  demoHint?: string | undefined;
  /** Called when the user asks us to add an organisation that is not listed. */
  notListedReason: "school_not_listed" | "employer_not_listed";
}

/** Loads one organisation by id (used to show a school or employer chosen on an earlier visit). */
export function useOrganisation(id: string | undefined): OrganisationResult | null {
  const [org, setOrg] = useState<{ id: string; value: OrganisationResult } | null>(null);
  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    api<{ organisation: OrganisationResult }>(`/api/onboarding/organisations/${id}/calendar`)
      .then((r) => !cancelled && setOrg({ id, value: r.organisation }))
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [id]);
  return id && org?.id === id ? org.value : null;
}

/** Searchable list of schools or employers with an "ask us to add it" path for ones that are missing. */
export function OrgPicker({ type, value, onChange, label, placeholder, error, demoHint, notListedReason }: Props) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<OrganisationResult[]>([]);
  const [searched, setSearched] = useState(false);
  const [requestMsg, setRequestMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const q = query.trim();
    if (!q) return;
    let cancelled = false;
    const t = setTimeout(() => {
      api<{ organisations: OrganisationResult[] }>(`/api/onboarding/organisations?type=${type}&q=${encodeURIComponent(q)}`)
        .then((r) => {
          if (cancelled) return;
          setResults(r.organisations);
          setSearched(true);
        })
        .catch(() => !cancelled && setSearched(true));
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [query, type]);

  async function requestAdd() {
    setBusy(true);
    try {
      await api("/api/onboarding/waitlist", { method: "POST", body: { reason: notListedReason, note: query.trim() } });
      setRequestMsg(`Thanks, we've noted "${query.trim()}" and will look into adding it. You can pick another ${type === "school" ? "school" : "employer"} meanwhile.`);
    } catch (e) {
      setRequestMsg(e instanceof ApiError ? e.message : "Could not send that request. Try again.");
    } finally {
      setBusy(false);
    }
  }

  if (value) {
    return (
      <div className="card" aria-live="polite">
        <div className="row between">
          <div>
            <h2>{value.name}</h2>
            {value.site && <small>{value.site.address} (pre-filled)</small>}
          </div>
          <button type="button" className="link-btn" onClick={() => { onChange(null); setQuery(""); setResults([]); setSearched(false); }}>Change</button>
        </div>
        {error && <span className="err" role="alert">⚠ {error}</span>}
      </div>
    );
  }

  const shown = query.trim() ? results : [];
  return (
    <div style={{ display: "grid", gap: 8 }}>
      <Field label={label} error={error}>
        <input className="input" type="search" autoComplete="off" placeholder={placeholder} value={query} onChange={(e) => { setQuery(e.target.value); setRequestMsg(null); }} />
      </Field>
      {demoHint && <p className="hint"><DemoBadge />{demoHint}</p>}
      {shown.length > 0 && (
        <ul className="results" aria-label="Matches">
          {shown.map((o) => (
            <li key={o.id}>
              <button type="button" onClick={() => onChange(o)}>
                <strong>{o.name}</strong>
                {o.site && (<><br /><small>{o.site.address}</small></>)}
              </button>
            </li>
          ))}
        </ul>
      )}
      {query.trim() && searched && shown.length === 0 && (
        <div className="card" role="status">
          <p>We couldn't find "{query.trim()}" on our list.</p>
          {requestMsg ? <p className="hint">{requestMsg}</p> : <button type="button" className="btn alt" disabled={busy} onClick={requestAdd}>Ask us to add it</button>}
        </div>
      )}
    </div>
  );
}

/** The organisation's name as a plain row, for review screens. */
export function OrgSummaryName({ id }: { id: string | undefined }) {
  const org = useOrganisation(id);
  if (!org) return null;
  return (
    <div className="row between" style={{ alignItems: "flex-start" }}>
      <small style={{ minWidth: 96 }}>Employer</small>
      <span style={{ textAlign: "right" }}>{org.name}</span>
    </div>
  );
}
