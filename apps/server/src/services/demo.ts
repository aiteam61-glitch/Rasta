import { asc, eq } from "drizzle-orm";
import type { DemoUser } from "@rasta/shared";
import type { Db } from "../db/client.js";
import { children, guardians, riders, rosters, users, drivers, vehicles, waitlistEntries } from "../db/schema.js";
import { driverEligibility } from "./eligibility.js";

const WEEKDAY = ["", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

/** Seeded users for the role switcher, each with a one-line reason they exist. Demo mode only. */
export function listDemoUsers(db: Db): DemoUser[] {
  const all = db.select().from(users).where(eq(users.active, true)).orderBy(asc(users.role), asc(users.name)).all();
  return all.map((u) => {
    let note = "";
    if (u.role === "ops_admin") note = "Operations console, can reset demo data";
    else if (u.role === "school_admin") note = "School partner portal (later milestone)";
    else if (u.role === "hr_admin") note = "Company partner portal (later milestone)";
    else if (u.role === "parent") {
      const kids = db
        .select({ name: riders.name, grade: children.grade })
        .from(guardians)
        .innerJoin(riders, eq(riders.id, guardians.childRiderId))
        .innerJoin(children, eq(children.riderId, riders.id))
        .where(eq(guardians.userId, u.id))
        .all();
      const waiting = db.select({ id: waitlistEntries.id }).from(waitlistEntries).where(eq(waitlistEntries.userId, u.id)).get();
      note = kids.length > 0 ? `Parent of ${kids.map((k) => `${k.name} (grade ${k.grade})`).join(", ")}` : waiting ? "On the waitlist: asked for a route outside the pilot area" : "Parent with no children yet";
    } else if (u.role === "adult") {
      const rows = db.select({ shift: rosters.shift, date: rosters.date, note: rosters.note }).from(riders).innerJoin(rosters, eq(rosters.riderId, riders.id)).where(eq(riders.userId, u.id)).all();
      const shift = rows.find((r) => ["day", "evening", "night"].includes(r.shift))?.shift ?? "unknown";
      const leave = rows.filter((r) => r.shift === "leave").map((r) => r.date).sort();
      const offDays = new Set(rows.filter((r) => r.shift === "weekly_off" && r.note === "Weekly off").map((r) => new Date(`${r.date}T00:00:00Z`).getUTCDay() || 7));
      const extras: string[] = [];
      const weekdayOff = [...offDays].filter((d) => d <= 5);
      if (weekdayOff.length) extras.push(`weekly off ${weekdayOff.map((d) => WEEKDAY[d]).join("/")}`);
      if (leave.length) extras.push(`on leave ${leave[0]} to ${leave[leave.length - 1]}`);
      note = `${shift[0]!.toUpperCase()}${shift.slice(1)} shift${extras.length ? `, ${extras.join(", ")}` : ""}`;
    } else if (u.role === "driver") {
      const row = db.select({ id: drivers.id, standby: drivers.isStandby, type: vehicles.type }).from(drivers).leftJoin(vehicles, eq(vehicles.id, drivers.vehicleId)).where(eq(drivers.userId, u.id)).get();
      if (row) {
        const e = driverEligibility(db, row.id);
        note = `${row.standby ? "Standby " : ""}${row.type ?? "no vehicle"}${e.eligible ? "" : `, NOT assignable: ${e.reasons[0]}`}`;
      }
    }
    return { id: u.id, name: u.name, role: u.role, organisationId: u.organisationId, phone: u.phone, note };
  });
}
