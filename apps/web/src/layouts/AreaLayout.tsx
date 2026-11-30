import { Link, Navigate, Outlet, useNavigate } from "react-router-dom";
import { ROLE_HOME_AREA, ROLE_LABELS, type AppArea } from "@rasta/shared";
import { useAuth } from "../auth";
import { DemoBadge } from "../components/DemoBadge";

/**
 * Frontend mirror of the backend role gate: redirects signed-out visitors and explains wrong-role access.
 * The server still enforces every rule; this only avoids showing screens that would fail.
 */
export function AreaLayout({ area, title }: { area: AppArea; title: string }) {
  const { user, loading, signOut } = useAuth();
  const navigate = useNavigate();

  if (loading) return <p className="p-6 text-slate-600" role="status">Checking your session…</p>;
  if (!user) return <Navigate to="/login" replace />;

  const home = ROLE_HOME_AREA[user.role];
  const allowed = home === area;

  return (
    <div className="min-h-screen" data-area={area}>
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-white px-4 py-3">
        <span className="text-lg font-semibold text-teal-800">Rasta · {title}</span>
        <div className="flex items-center gap-2 text-sm">
          <span>
            {user.name} <span className="text-slate-500">({ROLE_LABELS[user.role]})</span>
          </span>
          <DemoBadge>Demo session</DemoBadge>
          <button
            type="button"
            className="min-h-11 rounded px-3 text-teal-800 underline"
            onClick={async () => {
              await signOut();
              navigate("/login");
            }}
          >
            Switch role
          </button>
        </div>
      </header>
      <main className="mx-auto max-w-5xl p-4">
        {allowed ? (
          <Outlet />
        ) : (
          <section role="alert" className="rounded-lg border border-red-300 bg-red-50 p-4">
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
