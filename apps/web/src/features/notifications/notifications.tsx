import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { SOCKET_EVENTS, type NotificationFeed, type NotificationView } from "@rasta/shared";
import { api } from "../../api";
import { useAuth } from "../../auth";
import { getSocket } from "../../socket";

export type BrowserPermission = "unsupported" | "default" | "granted" | "denied";

interface NotificationsState {
  notifications: NotificationView[];
  unread: number;
  /** Whether the browser may show system notifications. They only appear while a Rasta tab is open. */
  permission: BrowserPermission;
  enableBrowserAlerts: () => Promise<void>;
  markRead: (ids?: string[]) => Promise<void>;
}

const NotificationsContext = createContext<NotificationsState | null>(null);

const currentPermission = (): BrowserPermission => (typeof Notification === "undefined" ? "unsupported" : Notification.permission);

/** Shows a system notification. It never throws: a browser that refuses simply gets the in-app feed. */
function showBrowserNotification(n: NotificationView) {
  if (currentPermission() !== "granted") return;
  try {
    new Notification(n.title, { body: n.body, tag: n.id });
  } catch {
    /* some browsers only allow notifications from a service worker; the feed still has it */
  }
}

/**
 * The signed-in user's own notification feed. It loads once, then the server pushes each new notification over the live
 * channel to this user's room only. Each one is also shown as a browser notification when the person has allowed that.
 */
export function NotificationsProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const userId = user?.id ?? null;
  // The feed remembers whose it is, so signing in as someone else never shows the previous person's notifications.
  const [feed, setFeed] = useState<{ userId: string; notifications: NotificationView[]; unread: number } | null>(null);
  const [permission, setPermission] = useState<BrowserPermission>(currentPermission);

  // The person may change the permission in the browser's site settings, so look again whenever they come back to the tab.
  useEffect(() => {
    const recheck = () => setPermission(currentPermission());
    window.addEventListener("focus", recheck);
    document.addEventListener("visibilitychange", recheck);
    return () => {
      window.removeEventListener("focus", recheck);
      document.removeEventListener("visibilitychange", recheck);
    };
  }, []);

  useEffect(() => {
    if (!userId) return;
    let cancelled = false;
    api<NotificationFeed>("/api/notifications?limit=50")
      .then((f) => !cancelled && setFeed({ userId, notifications: f.notifications, unread: f.unread }))
      .catch(() => undefined);
    const socket = getSocket();
    const onNew = (n: NotificationView) => {
      setFeed((prev) => {
        const base = prev?.userId === userId ? prev : { userId, notifications: [], unread: 0 };
        if (base.notifications.some((x) => x.id === n.id)) return base;
        return { userId, notifications: [n, ...base.notifications].slice(0, 50), unread: base.unread + (n.readAt ? 0 : 1) };
      });
      showBrowserNotification(n);
    };
    socket.on(SOCKET_EVENTS.notificationNew, onNew);
    return () => {
      cancelled = true;
      socket.off(SOCKET_EVENTS.notificationNew, onNew);
    };
  }, [userId]);

  const markRead = useCallback(
    async (ids?: string[]) => {
      if (!userId) return;
      await api("/api/notifications/read", { method: "POST", body: ids ? { ids } : {} });
      const stamp = new Date().toISOString();
      setFeed((prev) => {
        if (prev?.userId !== userId) return prev;
        const notifications = prev.notifications.map((n) => (!n.readAt && (!ids || ids.includes(n.id)) ? { ...n, readAt: stamp } : n));
        return { ...prev, notifications, unread: notifications.filter((n) => !n.readAt).length };
      });
    },
    [userId],
  );

  const enableBrowserAlerts = useCallback(async () => {
    if (typeof Notification === "undefined") return;
    setPermission(await Notification.requestPermission());
  }, []);

  const mine = feed?.userId === userId ? feed : null;
  const value = useMemo<NotificationsState>(
    () => ({ notifications: mine?.notifications ?? [], unread: mine?.unread ?? 0, permission, enableBrowserAlerts, markRead }),
    [mine, permission, enableBrowserAlerts, markRead],
  );
  return <NotificationsContext.Provider value={value}>{children}</NotificationsContext.Provider>;
}

export function useNotifications(): NotificationsState {
  const ctx = useContext(NotificationsContext);
  if (!ctx) throw new Error("useNotifications must be used inside NotificationsProvider");
  return ctx;
}
