import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { NotificationFeed, NotificationView, SessionUser } from "@rasta/shared";
import { liveNow } from "../../clock.js";
import type { Db } from "../../db/client.js";
import { notifications } from "../../db/schema.js";

/** A user's own notifications, newest first. Nobody can read anyone else's. */
export function listNotifications(db: Db, user: SessionUser, opts: { limit?: number; priority?: "high" } = {}): NotificationFeed {
  const limit = Math.min(Math.max(opts.limit ?? 30, 1), 100);
  const mine = eq(notifications.userId, user.id);
  const rows = db
    .select()
    .from(notifications)
    .where(opts.priority ? and(mine, eq(notifications.priority, opts.priority)) : mine)
    .orderBy(desc(notifications.createdAt), desc(notifications.id))
    .limit(limit)
    .all();
  const unread = db.select({ c: sql<number>`count(*)` }).from(notifications).where(and(mine, isNull(notifications.readAt), opts.priority ? eq(notifications.priority, opts.priority) : undefined)).get()?.c ?? 0;
  return {
    notifications: rows.map((r): NotificationView => ({ id: r.id, type: r.type, title: r.title, body: r.body, tripId: r.tripId, priority: r.priority, createdAt: r.createdAt, readAt: r.readAt })),
    unread,
  };
}

/** Marks the user's own notifications read: the ones named, or all of them. Ids belonging to someone else are ignored. */
export function markNotificationsRead(db: Db, user: SessionUser, ids?: string[]): { updated: number } {
  const mine = and(eq(notifications.userId, user.id), isNull(notifications.readAt));
  const res = db
    .update(notifications)
    .set({ readAt: liveNow().toISOString() })
    .where(ids ? and(mine, inArray(notifications.id, ids.length > 0 ? ids : ["-"])) : mine)
    .run();
  return { updated: res.changes };
}
