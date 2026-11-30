import { useEffect, useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { ROLE_HOME_AREA, ROLE_LABELS, ROLES, type DemoUser, type Role, type SessionUser } from "@rasta/shared";
import { api, ApiError } from "../api";
import { useAuth } from "../auth";
import { closeSocket } from "../socket";
import { DemoBadge } from "../components/DemoBadge";

export function Login() {
  const { user, refresh } = useAuth();
  const navigate = useNavigate();
  const [users, setUsers] = useState<DemoUser[]>([]);
  const [usersError, setUsersError] = useState<string | null>(null);
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [codeSent, setCodeSent] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<{ users: DemoUser[] }>("/auth/demo-users")
      .then((r) => setUsers(r.users))
      .catch((e: unknown) => setUsersError(e instanceof ApiError ? e.message : "Could not load demo users"));
  }, []);

  async function finish(u: SessionUser) {
    closeSocket(); // a new sign-in starts a new live connection with its own rooms
    await refresh();
    const area = ROLE_HOME_AREA[u.role];
    navigate(area ? `/${area}` : "/login");
  }

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setFormError(null);
    try {
      await fn();
    } catch (e) {
      setFormError(e instanceof ApiError ? e.message : "Something went wrong. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  const requestCode = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const r = await api<{ message: string }>("/auth/request-code", { method: "POST", body: { phone } });
      setCodeSent(r.message);
    });
  };
  const verify = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const r = await api<{ user: SessionUser }>("/auth/verify", { method: "POST", body: { phone, code } });
      await finish(r.user);
    });
  };
  const switchTo = (id: string) =>
    void run(async () => {
      const r = await api<{ user: SessionUser }>("/auth/demo-login", { method: "POST", body: { userId: id } });
      await finish(r.user);
    });

  const byRole = (role: Role) => users.filter((u) => u.role === role);
  const input = "mt-1 block min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3";

  return (
    <main className="mx-auto max-w-2xl p-6">
      <h1 className="text-2xl font-semibold text-teal-800">Rasta</h1>
      <p className="mt-1 text-slate-600">Your daily commute, planned in advance.</p>

      <div className="mt-6 rounded-lg border border-amber-300 bg-amber-50 p-4">
        <p className="font-medium"><DemoBadge /> Demo sign-in</p>
        <p className="mt-1 text-sm text-slate-700">
          No SMS is sent and nothing here verifies a real identity. Sign in with any seeded phone number and the fixed code, or pick a seeded user below.
        </p>
      </div>

      {user && <p className="mt-4 text-sm" role="status">Signed in as {user.name}. Pick another user below to switch.</p>}
      {formError && <p role="alert" className="mt-4 text-red-700">✖ {formError}</p>}

      <section className="mt-6" aria-labelledby="phone-h">
        <h2 id="phone-h" className="text-lg font-semibold">Phone and code <DemoBadge /></h2>
        <form onSubmit={codeSent ? verify : requestCode} className="mt-2 space-y-3">
          <label className="block text-sm font-medium">
            Mobile number
            <input className={input} inputMode="tel" autoComplete="tel" placeholder="e.g. 90000 10001" value={phone} onChange={(e) => { setPhone(e.target.value); setCodeSent(null); }} required />
          </label>
          {codeSent && (
            <label className="block text-sm font-medium">
              6-digit code
              <input className={input} inputMode="numeric" autoComplete="one-time-code" placeholder="123456" value={code} onChange={(e) => setCode(e.target.value)} required />
              <span className="mt-1 block text-sm font-normal text-slate-600"><DemoBadge /> {codeSent}</span>
            </label>
          )}
          <button type="submit" disabled={busy} className="min-h-11 rounded-lg bg-teal-800 px-4 text-white disabled:opacity-50">
            {codeSent ? "Verify and sign in" : "Send code"}
          </button>
        </form>
      </section>

      <section className="mt-8" aria-labelledby="switch-h">
        <h2 id="switch-h" className="text-lg font-semibold">Role switcher <DemoBadge /></h2>
        {usersError && <p role="alert" className="text-red-700">✖ {usersError} Is the server running?</p>}
        {ROLES.map((role) => {
          const group = byRole(role);
          if (group.length === 0) return null;
          const area = ROLE_HOME_AREA[role];
          return (
            <div key={role} className="mt-4">
              <h3 className="text-sm font-semibold uppercase tracking-wide text-slate-500">{ROLE_LABELS[role]}{!area && " · no screens in this build"}</h3>
              <ul className="mt-1 space-y-2">
                {group.map((u) => (
                  <li key={u.id}>
                    <button
                      type="button"
                      disabled={busy || !area}
                      onClick={() => switchTo(u.id)}
                      className="flex min-h-11 w-full flex-col items-start rounded-lg border border-slate-300 bg-white px-4 py-2 text-left hover:border-teal-700 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <span className="font-medium">{u.name}</span>
                      <span className="text-sm text-slate-600">{u.note} · {u.phone}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          );
        })}
      </section>
    </main>
  );
}
