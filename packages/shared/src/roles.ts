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

/** The three app surfaces and the roles allowed in each (frontend routing hint only; the backend enforces access). */
export const APP_AREAS = ["rider", "driver", "ops"] as const;
export type AppArea = (typeof APP_AREAS)[number];

export const ROLE_HOME_AREA: Record<Role, AppArea> = {
  parent: "rider",
  adult: "rider",
  driver: "driver",
  school_admin: "ops",
  hr_admin: "ops",
  ops_admin: "ops",
};
