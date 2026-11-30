import { Link } from "react-router-dom";
import { EmptyState } from "../../components/ui";
import { useNotifications } from "./notifications";

const stamp = (iso: string) => new Date(iso).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

/** /rider/alerts: the in-app feed of everything that happened on this family's rides, newest first. */
export function AlertsPage() {
  const { notifications, unread, permission, enableBrowserAlerts, markRead } = useNotifications();
  return (
    <section className="rider-main" aria-labelledby="alerts-h">
      <div className="row between">
        <h1 id="alerts-h">Alerts</h1>
        <Link className="link-btn" to="/rider/today">Today</Link>
      </div>

      {permission === "default" && (
        <div className="card">
          <p><b>Get alerts on this device</b></p>
          <p className="mute">Show a browser notification when something happens on a ride. They appear only while Rasta is open in a tab.</p>
          <button type="button" className="btn alt" onClick={() => void enableBrowserAlerts()}>Turn on browser alerts</button>
        </div>
      )}
      {permission === "granted" && <p className="mute">✔ Browser alerts are on while Rasta is open in a tab.</p>}
      {permission === "denied" && <p className="mute">Browser alerts are blocked in this browser. You can still see everything here.</p>}

      <div className="row between">
        <p role="status">{unread > 0 ? `${unread} unread` : "All caught up"}</p>
        <button type="button" className="link-btn" disabled={unread === 0} onClick={() => void markRead()}>Mark all as read</button>
      </div>

      {notifications.length === 0 ? (
        <EmptyState icon="🔔" title="No alerts yet">Alerts for your rides appear here, such as when your driver is confirmed or your child has boarded.</EmptyState>
      ) : (
        <ul className="feed" aria-label="Alerts">
          {notifications.map((n) => (
            <li key={n.id} className={`card feed-item${n.readAt ? "" : " unread"}${n.priority === "high" ? " high" : ""}`}>
              <div className="row between">
                <b>{n.priority === "high" ? "⚠ " : n.readAt ? "" : "● "}{n.title}</b>
                {!n.readAt && <span className="chip">New</span>}
              </div>
              <p>{n.body}</p>
              <div className="row between">
                <small>{stamp(n.createdAt)}</small>
                <span>
                  {n.tripId && <Link className="link-btn" to={`/rider/trip/${n.tripId}`}>View ride</Link>}
                  {!n.readAt && <button type="button" className="link-btn" onClick={() => void markRead([n.id])}>Mark read</button>}
                </span>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
