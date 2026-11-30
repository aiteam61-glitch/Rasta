/** Roles from PRD section 4. Students have no account in the MVP (rider profile only). */
export const ROLES = [
  "parent",
  "adult",
  "driver",
  "school_admin",
  "hr_admin",
  "ops_admin",
] as const;

export type Role = (typeof ROLES)[number];

/** The app surfaces that exist so far (frontend routing hint only; the backend enforces access). */
export const APP_AREAS = ["rider", "driver", "ops"] as const;
export type AppArea = (typeof APP_AREAS)[number];

/** Which area a role lands in. School and HR admins use the partner portal, which is a later milestone. */
export const ROLE_HOME_AREA: Record<Role, AppArea | null> = {
  parent: "rider",
  adult: "rider",
  driver: "driver",
  school_admin: null,
  hr_admin: null,
  ops_admin: "ops",
};

export const ROLE_LABELS: Record<Role, string> = {
  parent: "Parent",
  adult: "Working adult",
  driver: "Driver",
  school_admin: "School admin",
  hr_admin: "Company HR admin",
  ops_admin: "Operations admin",
};
