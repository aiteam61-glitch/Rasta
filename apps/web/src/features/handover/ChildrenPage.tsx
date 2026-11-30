import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import {
  GUARDIAN_RELATIONS, HANDOVER_RULES, HANDOVER_RULE_LABELS, SELF_DROP_MIN_AGE,
  type ChildProfileView, type GuardianView, type HandoverRule, type IdCardView,
} from "@rasta/shared";
import { api, ApiError, useApi } from "../../api";
import { DemoBadge } from "../../components/DemoBadge";
import { Button, Card, EmptyState, PageSkeleton } from "../../components/ui";
import { photoToDataUrl } from "./photo";

const placeholder = (photo: string | null) => !photo || photo.startsWith("data:image/svg");

/** /rider/children: each child's ID card, handover rule and guardians (call order, photo, phone), for the parent who set them up. */
export function ChildrenPage() {
  const [version, setVersion] = useState(0);
  const { data, error, loading } = useApi<{ children: ChildProfileView[] }>("/api/rider/children", version);
  const reload = () => setVersion((v) => v + 1);

  if (loading && !data) return <PageSkeleton className="rider-main" label="Loading your children" cards={2} />;
  if (error || !data) return <Card variant="notice" className="m-4" role="alert" title="Something did not load"><p>{error?.message ?? "Could not load your children."}</p><Button variant="alt" onClick={reload}>Try again</Button></Card>;
  return (
    <section className="rider-main" aria-labelledby="kids-h">
      <div className="row between">
        <h1 id="kids-h">Children and guardians</h1>
        <Link className="link-btn" to="/rider/today">Today</Link>
      </div>
      <p className="mute">Decide who may receive each child at home, and in what order we call them if nobody answers the door. <DemoBadge>Demo</DemoBadge> Codes go to a simulated SMS panel and photos are not checked by a real service.</p>
      {data.children.length === 0 && <EmptyState icon="👪" title="No children on this account">Handover settings, guardians and ID cards appear here for a child who rides to school. Adults travelling to work do not need them.</EmptyState>}
      {data.children.map((c) => <ChildCard key={c.riderId} child={c} onChanged={reload} />)}
    </section>
  );
}

function ChildCard({ child, onChanged }: { child: ChildProfileView; onChanged: () => void }) {
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [consent, setConsent] = useState(child.selfDropConsented);
  const [editing, setEditing] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

  async function run(fn: () => Promise<unknown>, ok: string) {
    setMessage(null);
    try {
      await fn();
      setMessage({ ok: true, text: ok });
      onChanged();
    } catch (e) {
      setMessage({ ok: false, text: e instanceof ApiError ? (e.details.map((d) => d.message).join("; ") || e.message) : "Something went wrong. Try again." });
    }
  }

  const setRule = (rule: HandoverRule) =>
    run(() => api(`/api/rider/children/${child.riderId}/handover-rule`, { method: "PUT", body: { rule, ...(rule === "self_drop" ? { selfDropConsent: consent } : {}) } }), `Handover rule saved: ${HANDOVER_RULE_LABELS[rule].title}.`);
  const move = (i: number, by: -1 | 1) => {
    const order = child.guardians.map((g) => g.id);
    const [moved] = order.splice(i, 1);
    order.splice(i + by, 0, moved!);
    return run(() => api(`/api/rider/children/${child.riderId}/guardians/reorder`, { method: "POST", body: { order } }), "Call order saved.");
  };

  return (
    <article className="card" aria-label={child.name}>
      <div className="row between">
        <h2>{child.name}</h2>
        <span className="chip grey">Age {child.age ?? "?"} · Grade {child.grade}</span>
      </div>

      <IdCard riderId={child.riderId} />

      <fieldset style={{ border: 0, padding: 0, margin: 0, display: "grid", gap: 8 }}>
        <legend style={{ fontWeight: 700 }}>How {child.name.split(" ")[0]} is handed over at home</legend>
        {HANDOVER_RULES.map((r) => {
          const blocked = r === "self_drop" && !child.selfDropEligible;
          return (
            <label key={r} className={`card opt${child.handoverRule === r ? " sel" : ""}`} style={{ minHeight: 56, opacity: blocked ? 0.6 : 1 }}>
              <input type="radio" name={`rule-${child.riderId}`} checked={child.handoverRule === r} disabled={blocked || (r === "self_drop" && !consent && child.handoverRule !== "self_drop")} onChange={() => void setRule(r)} />
              <span><strong>{HANDOVER_RULE_LABELS[r].title}</strong><br /><small>{HANDOVER_RULE_LABELS[r].body}</small>{blocked && <><br /><small>Only for children aged {SELF_DROP_MIN_AGE} or older.</small></>}</span>
            </label>
          );
        })}
        {child.selfDropEligible && (
          <label className="check" style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
            <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
            <span>I agree that {child.name.split(" ")[0]} may be dropped at home without a guardian checking them in. <small>(Needed before self-drop can be chosen. You can switch it off any time.)</small></span>
          </label>
        )}
        {child.handoverRule !== "self_drop" && child.selfDropEligible && consent && <button type="button" className="btn alt" onClick={() => void setRule("self_drop")}>Switch to self-drop</button>}
      </fieldset>

      <div style={{ display: "grid", gap: 8 }}>
        <h3>Guardians, in the order we call them</h3>
        <ol style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 8 }}>
          {child.guardians.map((g, i) => (
            <li key={g.id} className="card" style={{ gap: 8 }}>
              <div className="row between">
                <div className="row">
                  <span className="chip" aria-label={`Priority ${g.priority}`}>{g.priority}</span>
                  {g.photo ? <img src={g.photo} alt={`Photo of ${g.name}`} width={56} height={56} style={{ borderRadius: 10, objectFit: "cover" }} /> : <div className="avatar">{g.name[0]}</div>}
                  <div>
                    <p style={{ fontWeight: 700 }}>{g.name}</p>
                    <p className="mute">{g.relation} · {g.hasPhone ? g.phone : "No phone: uses a receiver card"}</p>
                    {placeholder(g.photo) && <small>Placeholder photo <DemoBadge>Demo</DemoBadge></small>}
                  </div>
                </div>
                <span className={g.authorisedHandover ? "chip ok" : "chip grey"}>{g.authorisedHandover ? "✔ May receive" : "✖ Not authorised"}</span>
              </div>
              <div className="chips">
                <button type="button" className="link-btn" disabled={i === 0} aria-label={`Move ${g.name} up`} onClick={() => void move(i, -1)}>▲ Up</button>
                <button type="button" className="link-btn" disabled={i === child.guardians.length - 1} aria-label={`Move ${g.name} down`} onClick={() => void move(i, 1)}>▼ Down</button>
                <button type="button" className="link-btn" aria-expanded={editing === g.id} onClick={() => setEditing(editing === g.id ? null : g.id)}>Edit</button>
                {g.authorisedHandover && <Link className="link-btn" to={`/rider/children/${child.riderId}/guardians/${g.id}/card`}>Receiver card</Link>}
                {!g.isAccountHolder && <button type="button" className="link-btn" aria-label={`Remove ${g.name}`} onClick={() => { if (window.confirm(`Remove ${g.name}?`)) void run(() => api(`/api/rider/children/${child.riderId}/guardians/${g.id}`, { method: "DELETE" }), `${g.name} was removed.`); }}>Remove</button>}
              </div>
              {editing === g.id && <GuardianForm childId={child.riderId} guardian={g} onDone={(t) => { setEditing(null); setMessage({ ok: true, text: t }); onChanged(); }} />}
            </li>
          ))}
        </ol>
        {adding ? (
          <GuardianForm childId={child.riderId} onDone={(t) => { setAdding(false); setMessage({ ok: true, text: t }); onChanged(); }} onCancel={() => setAdding(false)} />
        ) : (
          <button type="button" className="btn alt" onClick={() => setAdding(true)}>Add a guardian</button>
        )}
      </div>
      {message && <p role={message.ok ? "status" : "alert"} className={message.ok ? undefined : "err"}>{message.ok ? "✔" : "✖"} {message.text}</p>}
    </article>
  );
}

function IdCard({ riderId }: { riderId: string }) {
  const [card, setCard] = useState<IdCardView | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open || card) return;
    let cancelled = false;
    api<IdCardView>(`/api/rider/children/${riderId}/id-card`).then((c) => !cancelled && setCard(c)).catch((e: unknown) => !cancelled && setErr(e instanceof ApiError ? e.message : "Could not load the ID card."));
    return () => {
      cancelled = true;
    };
  }, [open, card, riderId]);
  return (
    <div style={{ display: "grid", gap: 8 }}>
      <button type="button" className="btn alt" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "Hide ID card" : "Show ID card (QR code)"}</button>
      {err && <p className="err" role="alert">⚠ {err}</p>}
      {open && card && (
        <div className="card print-area" role="group" aria-label={`ID card for ${card.name}`} style={{ alignItems: "center", textAlign: "center" }}>
          <p style={{ fontWeight: 700, fontSize: 20 }}>{card.name}</p>
          {card.schoolLabel && <p className="mute">{card.schoolLabel}</p>}
          <img src={card.qr} alt={`QR code for ${card.name}`} width={200} height={200} />
          <small>The driver scans this to board {card.name.split(" ")[0]}. <DemoBadge>Demo ID</DemoBadge> Not a government or school ID.</small>
          <button type="button" className="btn alt no-print" onClick={() => window.print()}>Print this card</button>
        </div>
      )}
    </div>
  );
}

function GuardianForm({ childId, guardian, onDone, onCancel }: { childId: string; guardian?: GuardianView; onDone: (text: string) => void; onCancel?: () => void }) {
  const [name, setName] = useState(guardian?.name ?? "");
  const [relation, setRelation] = useState<string>(guardian?.relation ?? "Grandmother");
  const [phone, setPhone] = useState(guardian?.phone ?? "");
  const [authorised, setAuthorised] = useState(guardian?.authorisedHandover ?? true);
  const [photo, setPhoto] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const editing = !!guardian;

  async function submit() {
    setBusy(true);
    setErr(null);
    try {
      const body = { name, relation, ...(editing && guardian!.isAccountHolder ? {} : { phone }), authorisedHandover: authorised, ...(photo ? { photo } : {}) };
      await api(`/api/rider/children/${childId}/guardians${editing ? `/${guardian!.id}` : ""}`, { method: editing ? "PATCH" : "POST", body });
      onDone(editing ? `${name} was updated.` : `${name} was added.`);
    } catch (e) {
      setErr(e instanceof ApiError ? (e.details.map((d) => d.message).join("; ") || e.message) : "Could not save.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="card" style={{ gap: 10 }} onSubmit={(e) => { e.preventDefault(); void submit(); }} aria-label={editing ? `Edit ${guardian!.name}` : "Add a guardian"}>
      <label className="field"><span className="label">Name</span><input className="input" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} /></label>
      <label className="field"><span className="label">Relation</span>
        <select className="select" value={relation} onChange={(e) => setRelation(e.target.value)}>{GUARDIAN_RELATIONS.map((r) => <option key={r}>{r}</option>)}</select>
      </label>
      {!(editing && guardian!.isAccountHolder) && (
        <label className="field"><span className="label">Mobile number (leave empty if they have no phone)</span>
          <input className="input" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="98450 12345" />
        </label>
      )}
      <label className="field"><span className="label">Photo (so the driver can check who is at the door)</span>
        <input className="input" type="file" accept="image/*" onChange={async (e) => {
          const f = e.target.files?.[0];
          if (!f) return;
          try { setPhoto(await photoToDataUrl(f)); setErr(null); } catch (x) { setErr(x instanceof Error ? x.message : "Could not use that photo."); }
        }} />
        {photo && <img src={photo} alt="New photo preview" width={64} height={64} style={{ borderRadius: 10, marginTop: 6 }} />}
      </label>
      <label className="check" style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
        <input type="checkbox" checked={authorised} onChange={(e) => setAuthorised(e.target.checked)} />
        <span>May receive the child at home</span>
      </label>
      {err && <p className="err" role="alert">⚠ {err}</p>}
      <button type="submit" className="btn" disabled={busy || name.trim().length < 2}>{busy ? "Saving…" : editing ? "Save changes" : "Add guardian"}</button>
      {onCancel && <button type="button" className="btn alt" onClick={onCancel}>Cancel</button>}
    </form>
  );
}
