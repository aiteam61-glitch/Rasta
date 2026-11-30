import { useEffect, useMemo, useState } from "react";
import type { SmsMessageView } from "@rasta/shared";
import { api, ApiError } from "../../api";

const stamp = (iso: string) => new Date(iso).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit", second: "2-digit" });

/**
 * /demo/sms: a simulated phone inbox. It shows the text messages Rasta would send (such as handover codes) without sending anything to a real phone.
 * It is a demo tool: open it on a second screen to play the part of the guardian's phone. It only exists while the server is in demo mode.
 */
export function SmsPanel() {
  const [messages, setMessages] = useState<SmsMessageView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [phone, setPhone] = useState("");

  useEffect(() => {
    let cancelled = false;
    const load = () =>
      api<{ messages: SmsMessageView[] }>(`/api/demo/sms${phone ? `?phone=${encodeURIComponent(phone)}` : ""}`)
        .then((r) => {
          if (cancelled) return;
          setMessages(r.messages);
          setError(null);
        })
        .catch((e: unknown) => !cancelled && setError(e instanceof ApiError && e.status === 404 ? "The SMS demo panel is only available in demo mode." : "Could not reach the server."));
    void load();
    const t = setInterval(load, 3000);
    return () => {
      cancelled = true;
      clearInterval(t);
    };
  }, [phone]);

  const phones = useMemo(() => [...new Map((messages ?? []).map((m) => [m.to, m.toName])).entries()], [messages]);

  return (
    <main style={{ maxWidth: 430, margin: "0 auto", padding: 16, display: "grid", gap: 12, minHeight: "100vh" }}>
      <header style={{ display: "grid", gap: 6 }}>
        <h1 style={{ fontSize: 24 }}>Simulated SMS inbox <span className="demo-pill" style={{ background: "#fde68a", color: "#78350f", borderRadius: 6, padding: "2px 8px", fontSize: 13, fontWeight: 700, textTransform: "uppercase" }}>Demo</span></h1>
        <p className="mute" role="note">Demo only. Nothing here is sent to a real phone. This shows the handover codes Rasta would text to each authorised guardian.</p>
      </header>

      <label className="field">
        <span className="label">Show messages for</span>
        <select className="select" value={phone} onChange={(e) => setPhone(e.target.value)}>
          <option value="">Every phone</option>
          {phones.map(([p, n]) => <option key={p} value={p}>{n} ({p})</option>)}
          {phone && !phones.some(([p]) => p === phone) && <option value={phone}>{phone}</option>}
        </select>
      </label>

      {error && <p role="alert" className="err">⚠ {error}</p>}
      {messages && messages.length === 0 && !error && <p className="card" role="status">No messages yet. Codes are sent when a driver is about 5 minutes from a child's home.</p>}
      <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 10 }} aria-label="Messages" aria-live="polite">
        {(messages ?? []).map((m) => (
          <li key={m.id} className="card" style={{ gap: 4, borderRadius: 18 }}>
            <div className="row between">
              <strong>To {m.toName}</strong>
              <small>{stamp(m.createdAt)}</small>
            </div>
            <small className="mute">{m.to} · Demo SMS</small>
            <p style={{ whiteSpace: "pre-wrap" }}>{m.body}</p>
          </li>
        ))}
      </ul>
    </main>
  );
}
