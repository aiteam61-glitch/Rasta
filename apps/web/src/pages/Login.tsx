import { useEffect, useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { ROLE_HOME_AREA, ROLE_LABELS, ROLES, type DemoUser, type Role, type SessionUser } from "@rasta/shared";
import { api, ApiError } from "../api";
import { useAuth } from "../auth";
import { closeSocket } from "../socket";
import { DemoBadge } from "../components/DemoBadge";
import { Button, Card, Logo, PageSkeleton } from "../components/ui";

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
  const input = "mt-1 block min-h-12 w-full rounded-xl border border-ct-line bg-ct-card px-3 text-ct-ink";

  return (
    <main className="mx-auto max-w-2xl p-5 md:p-8">
      <header className="grid justify-items-start gap-3">
        <Logo size={56} wordmark={false} />
        <div>
          <h1 className="text-3xl font-bold text-ct-teal-dark">Rasta</h1>
          <p className="mt-1 text-ct-mute">Your daily commute, planned in advance.</p>
        </div>
      </header>

      <Card variant="notice" className="mt-6">
        <p className="font-bold"><DemoBadge /> Demo sign-in</p>
        <p className="text-sm">No SMS is sent and nothing here verifies a real identity. Sign in with any seeded phone number and the fixed code, or pick a seeded user below.</p>
      </Card>

      {user && <p className="mt-4 text-sm" role="status">✔ Signed in as {user.name}. Pick another user below to switch.</p>}
      {formError && <p role="alert" className="err mt-4">⚠ {formError}</p>}

      <Card className="mt-6" title={<>Phone and code <DemoBadge /></>}>
        <form onSubmit={codeSent ? verify : requestCode} className="grid gap-3">
          <label className="block text-sm font-medium">
            Mobile number
            <input className={input} inputMode="tel" autoComplete="tel" placeholder="e.g. 90000 10001" value={phone} onChange={(e) => { setPhone(e.target.value); setCodeSent(null); }} required />
          </label>
          {codeSent && (
            <label className="block text-sm font-medium">
              6-digit code
              <input className={input} inputMode="numeric" autoComplete="one-time-code" placeholder="123456" value={code} onChange={(e) => setCode(e.target.value)} required />
              <span className="mt-1 block text-sm font-normal text-ct-mute"><DemoBadge /> {codeSent}</span>
            </label>
          )}
          <Button type="submit" loading={busy} loadingLabel="One moment…">{codeSent ? "Verify and sign in" : "Send code"}</Button>
        </form>
      </Card>

      <section className="mt-8" aria-labelledby="switch-h">
        <h2 id="switch-h" className="text-lg font-bold">Role switcher <DemoBadge /></h2>
        {usersError && <p role="alert" className="err">⚠ {usersError} Is the server running?</p>}
        {users.length === 0 && !usersError && <div className="mt-3"><PageSkeleton label="Loading the demo users" cards={2} /></div>}
        {ROLES.map((role) => {
          const group = byRole(role);
          if (group.length === 0) return null;
          const area = ROLE_HOME_AREA[role];
          return (
            <div key={role} className="mt-5">
              <h3 className="text-sm font-bold uppercase tracking-wide text-ct-mute">{ROLE_LABELS[role]}</h3>
              {!area ? (
                <p className="mt-1 text-sm text-ct-mute">The {ROLE_LABELS[role].toLowerCase()} portal comes in a later build, so there is nothing to sign in to yet. ({group.map((u) => u.name).join(", ")})</p>
              ) : (
                <ul className="mt-1 grid gap-2">
                  {group.map((u) => (
                    <li key={u.id}>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => switchTo(u.id)}
                        className="flex min-h-12 w-full flex-col items-start rounded-xl border border-ct-line bg-ct-card px-4 py-2 text-left hover:border-ct-teal disabled:cursor-wait disabled:opacity-60"
                      >
                        <span className="font-bold">{u.name}</span>
                        <span className="text-sm text-ct-mute">{u.note} · {u.phone}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          );
        })}
      </section>
    </main>
  );
}
