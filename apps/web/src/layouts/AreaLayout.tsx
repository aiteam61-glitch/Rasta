import { Link, NavLink, Navigate, Outlet, useNavigate } from "react-router-dom";
import { ROLE_HOME_AREA, ROLE_LABELS, type AppArea } from "@rasta/shared";
import { useAuth } from "../auth";
import { DemoBadge } from "../components/DemoBadge";
import { useDriverDark } from "../features/driver/theme";
import { useNotifications } from "../features/notifications/notifications";

/**
 * Frontend mirror of the backend role gate: redirects signed-out visitors and explains wrong-role access.
 * The server still enforces every rule; this only avoids showing screens that would fail.
 */
export function AreaLayout({ area, title }: { area: AppArea; title: string }) {
  const { user, loading, signOut } = useAuth();
  const navigate = useNavigate();
  const [dark, toggleDark] = useDriverDark();
  const { unread } = useNotifications();

  if (loading) return <p className="p-6 text-slate-600" role="status">Checking your session…</p>;
  if (!user) return <Navigate to="/login" replace />;

  const home = ROLE_HOME_AREA[user.role];
  const allowed = home === area;
  const rider = area === "rider";
  const driver = area === "driver";

  return (
    <div className={rider ? "rider-shell" : driver ? `driver-shell${dark ? " dark" : ""}` : "min-h-screen"} data-area={area}>
      <header className="app-header flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-white px-4 py-2">
        <span className="text-lg font-bold" style={{ color: "var(--teal-d)" }}>Rasta{rider ? "" : ` · ${title}`}</span>
        <div className="flex items-center gap-2 text-sm">
          {!rider && (
            <span>
              {user.name} <span className="text-slate-500">({ROLE_LABELS[user.role]})</span>
            </span>
          )}
          {rider && allowed && (
            <NavLink to="/rider/alerts" className="link-btn inline-flex items-center gap-1" aria-label={unread > 0 ? `Alerts, ${unread} unread` : "Alerts"}>
              🔔 Alerts {unread > 0 && <span className="badge" data-testid="unread-badge">{unread}</span>}
            </NavLink>
          )}
          {driver && <button type="button" className="link-btn" aria-pressed={dark} onClick={toggleDark}>{dark ? "Light mode" : "Dark mode"}</button>}
          <DemoBadge>Demo session</DemoBadge>
          <button
            type="button"
            className="link-btn"
            onClick={async () => {
              await signOut();
              navigate("/login");
            }}
          >
            Switch role
          </button>
        </div>
      </header>
      {area === "ops" && allowed && (
        <nav aria-label="Operations" className="flex gap-1 border-b border-slate-200 bg-white px-4">
          {[["/ops", "Overview", true], ["/ops/live", "Live", false], ["/ops/economics", "Economics", false], ["/ops/planner", "Planner", false]].map(([to, text, end]) => (
            <NavLink key={String(to)} to={String(to)} end={Boolean(end)} className={({ isActive }) => `inline-flex min-h-11 items-center px-3 font-medium ${isActive ? "border-b-4 border-teal-700 text-teal-900" : "text-slate-600"}`}>
              {String(text)}
            </NavLink>
          ))}
        </nav>
      )}
      <main className={rider || driver ? "flex flex-1 flex-col" : "mx-auto max-w-6xl p-4"}>
        {allowed ? (
          <Outlet />
        ) : (
          <section role="alert" className="m-4 rounded-lg border border-red-300 bg-red-50 p-4">
            <h1 className="text-lg font-semibold">Not available for your role</h1>
            <p className="mt-1 text-slate-700">
              The {title.toLowerCase()} area needs a different role than {ROLE_LABELS[user.role]}.{" "}
              {home ? <Link className="underline" to={`/${home}`}>Go to your area</Link> : "Your role has no screens in this build yet."}
            </p>
          </section>
        )}
      </main>
    </div>
  );
}
