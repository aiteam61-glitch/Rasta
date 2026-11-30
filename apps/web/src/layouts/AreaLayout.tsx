import { Link, NavLink, Navigate, Outlet, useLocation, useNavigate } from "react-router-dom";
import { ROLE_HOME_AREA, ROLE_LABELS, type AppArea } from "@rasta/shared";
import { useAuth } from "../auth";
import { DemoBadge } from "../components/DemoBadge";
import { BottomNav, Button, Card, Logo, PageSkeleton, type NavItem } from "../components/ui";
import { useDriverDark } from "../features/driver/theme";
import { useNotifications } from "../features/notifications/notifications";

const OPS_TABS: [string, string, boolean][] = [["/ops", "Overview", true], ["/ops/live", "Live", false], ["/ops/economics", "Economics", false], ["/ops/planner", "Planner", false]];

/**
 * Frontend mirror of the backend role gate: redirects signed-out visitors and explains wrong-role access.
 * The server still enforces every rule; this only avoids showing screens that would fail.
 * It also draws the top bar (with the logo) and, for riders, the bottom navigation.
 */
export function AreaLayout({ area, title }: { area: AppArea; title: string }) {
  const { user, loading, signOut } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [dark, toggleDark] = useDriverDark();
  const { unread } = useNotifications();

  if (loading) return <PageSkeleton className="p-6" label="Checking your session…" cards={1} />;
  if (!user) return <Navigate to="/login" replace />;

  const home = ROLE_HOME_AREA[user.role];
  const allowed = home === area;
  const rider = area === "rider";
  const driver = area === "driver";
  // The bottom bar goes away during onboarding, where "Continue" is the only thing to do.
  const riderNav: NavItem[] = [
    { to: "/rider/today", label: "Today", icon: "🏠" },
    { to: "/rider/alerts", label: "Alerts", icon: "🔔", badge: unread },
    { to: "/rider/billing", label: "Billing", icon: "🧾" },
    { to: "/rider/children", label: "Family", icon: "👪" },
  ];
  const showRiderNav = rider && allowed && !location.pathname.startsWith("/rider/onboarding");

  return (
    <div className={rider ? "rider-shell" : driver ? `driver-shell${dark ? " dark" : ""}` : "min-h-screen"} data-area={area}>
      <header className="app-header flex flex-wrap items-center justify-between gap-2 border-b border-ct-line bg-ct-card px-4 py-2">
        <Link to={home ? `/${home}` : "/login"} aria-label="Rasta home" className="inline-flex min-h-11 items-center">
          <Logo size={32} />
          {!rider && <span className="ml-2 text-sm font-semibold text-ct-mute">{title}</span>}
        </Link>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          {!rider && (
            <span>
              {user.name} <span className="text-ct-mute">({ROLE_LABELS[user.role]})</span>
            </span>
          )}
          {driver && <Button variant="quiet" inline aria-pressed={dark} onClick={toggleDark}>{dark ? "Light mode" : "Dark mode"}</Button>}
          <DemoBadge>Demo session</DemoBadge>
          <Button
            variant="quiet"
            inline
            onClick={async () => {
              await signOut();
              navigate("/login");
            }}
          >
            Switch role
          </Button>
        </div>
      </header>
      {area === "ops" && allowed && (
        <nav aria-label="Operations" className="flex gap-1 overflow-x-auto border-b border-ct-line bg-ct-card px-4">
          {OPS_TABS.map(([to, text, end]) => (
            <NavLink key={to} to={to} end={end} className={({ isActive }) => `inline-flex min-h-11 items-center whitespace-nowrap px-3 font-medium ${isActive ? "border-b-4 border-ct-teal font-bold text-ct-teal-dark" : "text-ct-mute"}`}>
              {text}
            </NavLink>
          ))}
        </nav>
      )}
      <main className={rider || driver ? "flex flex-1 flex-col" : "mx-auto w-full max-w-6xl p-4"}>
        {allowed ? (
          <Outlet />
        ) : (
          <Card variant="notice" className="m-4" role="alert" title={<>Not available for your role</>}>
            <p>
              The {title.toLowerCase()} area needs a different role than {ROLE_LABELS[user.role]}.{" "}
              {home ? <Link className="font-bold underline" to={`/${home}`}>Go to your area</Link> : "Your role has no screens in this build yet."}
            </p>
          </Card>
        )}
      </main>
      {showRiderNav && <BottomNav label="Rider" items={riderNav} />}
    </div>
  );
}
