/**
 * Static, fictitious demo data. Every name, phone, address, registration and document here is invented.
 * Coordinates sit in one compact neighbourhood of four localities (roughly 2 km across).
 */

export const IDS = {
  school: "org_school",
  company: "org_company",
  ops: "usr_ops_1",
  schoolAdmin: "usr_school_admin",
  hrAdmin: "usr_hr_admin",
} as const;

export const LOCALITIES = {
  lakeview: "Lakeview Colony",
  maple: "Maple Heights",
  temple: "Temple Road",
  orchard: "Orchard Enclave",
} as const;
export type Locality = keyof typeof LOCALITIES;

export interface PlaceSeed {
  id: string;
  label: string;
  kind: "home" | "school" | "workplace" | "depot";
  address: string;
  locality: Locality;
  lat: number;
  lng: number;
}

export const SCHOOL_PLACE: PlaceSeed = { id: "pl_school", label: "Sunrise Public School (fictional)", kind: "school", address: "Gate 2, School Lane", locality: "temple", lat: 12.9455, lng: 77.615 };
export const COMPANY_PLACE: PlaceSeed = { id: "pl_company", label: "Brightwave Technologies (fictional)", kind: "workplace", address: "Block C, Orchard Business Park", locality: "orchard", lat: 12.9565, lng: 77.629 };
export const DEPOT_PLACE: PlaceSeed = { id: "pl_depot", label: "Rasta demo depot", kind: "depot", address: "Service Road Yard", locality: "maple", lat: 12.944, lng: 77.612 };

// ---- Families and children ------------------------------------------------------------------------

export interface FamilySeed {
  key: string;
  parentUserId: string;
  parentName: string;
  parentPhone: string;
  home: PlaceSeed;
  /** A phone of "" means no phone: that guardian uses a receiver card with a fixed PIN (demo data). */
  secondGuardian?: { name: string; phone: string; relation: string; authorisedHandover: boolean; pin?: string };
}

const home = (id: string, address: string, locality: Locality, lat: number, lng: number): PlaceSeed => ({ id, label: "Home", kind: "home", address, locality, lat, lng });

export const FAMILIES: FamilySeed[] = [
  { key: "rao", parentUserId: "usr_parent_rao", parentName: "Sunita Rao", parentPhone: "+919000010001", home: home("pl_home_rao", "12, 2nd Cross, Lakeview Colony", "lakeview", 12.9361, 77.6062), secondGuardian: { name: "Kamala Rao", phone: "+919000019001", relation: "Grandmother", authorisedHandover: true } },
  { key: "shetty", parentUserId: "usr_parent_shetty", parentName: "Deepa Shetty", parentPhone: "+919000010002", home: home("pl_home_shetty", "7, Temple Road Extension", "temple", 12.9508, 77.6094), secondGuardian: { name: "Ramesh Shetty", phone: "+919000019002", relation: "Father", authorisedHandover: true } },
  { key: "menon", parentUserId: "usr_parent_menon", parentName: "Arjun Menon", parentPhone: "+919000010003", home: home("pl_home_menon", "4, Maple Heights Phase 1", "maple", 12.9428, 77.6171) },
  { key: "iyer", parentUserId: "usr_parent_iyer", parentName: "Lakshmi Iyer", parentPhone: "+919000010004", home: home("pl_home_iyer", "18, Maple Heights Phase 1", "maple", 12.9415, 77.6192), secondGuardian: { name: "Parvathi Iyer", phone: "", relation: "Grandmother", authorisedHandover: true, pin: "2468" } },
  { key: "pillai", parentUserId: "usr_parent_pillai", parentName: "Thomas Pillai", parentPhone: "+919000010005", home: home("pl_home_pillai", "31, Maple Heights Phase 2", "maple", 12.9432, 77.6203) },
  { key: "naidu", parentUserId: "usr_parent_naidu", parentName: "Harini Naidu", parentPhone: "+919000010006", home: home("pl_home_naidu", "3, Lake Road, Lakeview Colony", "lakeview", 12.9344, 77.6041), secondGuardian: { name: "Suresh Naidu", phone: "+919000019003", relation: "Uncle (not authorised for handover)", authorisedHandover: false } },
];

export interface ChildSeed {
  key: string;
  name: string;
  grade: number;
  family: string;
  /** Route group that serves this child (see GROUPS). */
  group: string;
  mode: "solo" | "pool";
  pricePaise: number;
  vehicleClass: "auto" | "van";
  outbound: [string, string];
  ret: [string, string];
  /** How the child is handed over at home. Defaults to a code being required. */
  handoverRule?: "code_required" | "code_or_photo" | "self_drop";
}

export const CHILDREN: ChildSeed[] = [
  { key: "aarav", name: "Aarav Rao", grade: 5, family: "rao", group: "g_rao", mode: "solo", pricePaise: 300000, vehicleClass: "auto", outbound: ["07:15", "07:45"], ret: ["15:15", "15:45"] },
  { key: "anika", name: "Anika Rao", grade: 2, family: "rao", group: "g_rao", mode: "solo", pricePaise: 300000, vehicleClass: "auto", outbound: ["07:15", "07:45"], ret: ["15:15", "15:45"] },
  { key: "vihaan", name: "Vihaan Shetty", grade: 7, family: "shetty", group: "g_shetty", mode: "solo", pricePaise: 300000, vehicleClass: "auto", outbound: ["07:20", "07:50"], ret: ["15:15", "15:45"], handoverRule: "code_or_photo" },
  { key: "diya", name: "Diya Shetty", grade: 4, family: "shetty", group: "g_shetty", mode: "solo", pricePaise: 300000, vehicleClass: "auto", outbound: ["07:20", "07:50"], ret: ["15:15", "15:45"] },
  { key: "kabir", name: "Kabir Menon", grade: 6, family: "menon", group: "g_maple", mode: "pool", pricePaise: 240000, vehicleClass: "van", outbound: ["07:00", "07:30"], ret: ["15:10", "15:40"] },
  { key: "myra", name: "Myra Iyer", grade: 3, family: "iyer", group: "g_maple", mode: "pool", pricePaise: 240000, vehicleClass: "van", outbound: ["07:00", "07:30"], ret: ["15:10", "15:40"] },
  { key: "reyansh", name: "Reyansh Pillai", grade: 8, family: "pillai", group: "g_maple", mode: "pool", pricePaise: 240000, vehicleClass: "van", outbound: ["07:00", "07:30"], ret: ["15:10", "15:40"], handoverRule: "self_drop" },
  { key: "saanvi", name: "Saanvi Naidu", grade: 1, family: "naidu", group: "g_naidu", mode: "solo", pricePaise: 380000, vehicleClass: "van", outbound: ["07:30", "08:00"], ret: ["15:20", "15:50"] },
];

// ---- Employees -----------------------------------------------------------------------------------------

export type ShiftKind = "day" | "evening" | "night";

export interface EmployeeSeed {
  n: number;
  name: string;
  age: number;
  shift: ShiftKind;
  /** ISO weekdays (1 = Monday) on which the employee is on a weekly off. */
  weeklyOff: number[];
  /** Approved leave, inclusive dates. */
  leave?: [string, string];
  group: string;
  mode: "solo" | "pool";
  vehicleClass: "auto" | "van";
  note: string;
  home: PlaceSeed;
}

export const SHIFT_TIMES: Record<ShiftKind, { start: string; end: string; outbound: [string, string]; ret: [string, string]; returnNextDay: boolean }> = {
  day: { start: "09:00", end: "18:00", outbound: ["08:15", "08:45"], ret: ["18:15", "18:45"], returnNextDay: false },
  evening: { start: "14:00", end: "22:00", outbound: ["13:00", "13:30"], ret: ["22:15", "22:45"], returnNextDay: false },
  night: { start: "22:00", end: "06:00", outbound: ["21:00", "21:30"], ret: ["06:15", "06:45"], returnNextDay: true },
};

export const EMPLOYEES: EmployeeSeed[] = [
  { n: 1, name: "Karthik Bhat", age: 34, shift: "day", weeklyOff: [6, 7], group: "g_day", mode: "pool", vehicleClass: "van", note: "Day shift, pooled", home: home("pl_home_e1", "22, Orchard Enclave Main", "orchard", 12.9478, 77.6248) },
  { n: 2, name: "Neha Joshi", age: 29, shift: "day", weeklyOff: [6, 7], group: "g_day", mode: "pool", vehicleClass: "van", note: "Day shift, pooled", home: home("pl_home_e2", "9, Temple Road", "temple", 12.9497, 77.6112) },
  { n: 3, name: "Vikram Singh", age: 41, shift: "evening", weeklyOff: [6, 7], group: "g_eve_e3", mode: "solo", vehicleClass: "auto", note: "Evening shift", home: home("pl_home_e3", "5, Lakeview Colony 1st Cross", "lakeview", 12.9357, 77.6055) },
  { n: 4, name: "Pooja Reddy", age: 27, shift: "night", weeklyOff: [6, 7], group: "g_night", mode: "pool", vehicleClass: "van", note: "Night shift, pooled", home: home("pl_home_e4", "27, Maple Heights Phase 2", "maple", 12.9424, 77.6185) },
  { n: 5, name: "Sanjay Gupta", age: 38, shift: "day", weeklyOff: [3, 7], group: "g_day", mode: "pool", vehicleClass: "van", note: "Day shift, weekly off Wednesday (works Saturday)", home: home("pl_home_e5", "40, Orchard Enclave Lane 3", "orchard", 12.9465, 77.6271) },
  { n: 6, name: "Ananya Das", age: 31, shift: "evening", weeklyOff: [6, 7], leave: ["2026-12-02", "2026-12-04"], group: "g_eve_e6", mode: "solo", vehicleClass: "auto", note: "Evening shift, approved leave 2-4 Dec", home: home("pl_home_e6", "14, Lake Road", "lakeview", 12.9349, 77.6047) },
  { n: 7, name: "Faisal Khan", age: 36, shift: "night", weeklyOff: [6, 7], group: "g_night", mode: "pool", vehicleClass: "van", note: "Night shift, pooled", home: home("pl_home_e7", "35, Maple Heights Phase 1", "maple", 12.9418, 77.6176) },
];

// ---- Drivers and vehicles ---------------------------------------------------------------------------------

export interface DriverSeed {
  n: number;
  name: string;
  vehicle: { type: "auto" | "van" | "car"; capacity: number; registration: string };
  standby: boolean;
  reliability: number;
  /** Driving licence expiry. Driver 5's licence lapsed the day before the demo date. */
  licenceValidUntil: string;
  licenceStatus: "valid" | "expired";
  note: string;
  home: PlaceSeed;
}

export const DRIVERS: DriverSeed[] = [
  { n: 1, name: "Ramesh Kumar", vehicle: { type: "auto", capacity: 3, registration: "DEMO-AUTO-01" }, standby: false, reliability: 0.95, licenceValidUntil: "2028-03-31", licenceStatus: "valid", note: "Auto", home: home("pl_home_d1", "2, Temple Road Lane", "temple", 12.9492, 77.6083) },
  { n: 2, name: "Suresh Babu", vehicle: { type: "auto", capacity: 3, registration: "DEMO-AUTO-02" }, standby: false, reliability: 0.92, licenceValidUntil: "2027-09-30", licenceStatus: "valid", note: "Auto", home: home("pl_home_d2", "16, Lakeview Colony 3rd Cross", "lakeview", 12.9366, 77.6071) },
  { n: 3, name: "Imran Pasha", vehicle: { type: "van", capacity: 6, registration: "DEMO-VAN-03" }, standby: false, reliability: 0.94, licenceValidUntil: "2028-01-15", licenceStatus: "valid", note: "Van", home: home("pl_home_d3", "8, Maple Heights Gate", "maple", 12.9411, 77.6168) },
  { n: 4, name: "Joseph Dsouza", vehicle: { type: "van", capacity: 6, registration: "DEMO-VAN-04" }, standby: false, reliability: 0.9, licenceValidUntil: "2027-12-31", licenceStatus: "valid", note: "Van", home: home("pl_home_d4", "21, Lake Road", "lakeview", 12.9358, 77.6036) },
  { n: 5, name: "Gopal Rao", vehicle: { type: "van", capacity: 6, registration: "DEMO-VAN-05" }, standby: false, reliability: 0.88, licenceValidUntil: "2026-11-29", licenceStatus: "expired", note: "Van, licence expired", home: home("pl_home_d5", "11, Orchard Enclave Gate", "orchard", 12.9459, 77.6255) },
  { n: 6, name: "Priya Nair", vehicle: { type: "car", capacity: 3, registration: "DEMO-CAR-06" }, standby: true, reliability: 0.91, licenceValidUntil: "2028-06-30", licenceStatus: "valid", note: "Standby car", home: home("pl_home_d6", "6, Temple Road", "temple", 12.9503, 77.6121) },
];

/**
 * Route groups used for the seeded history: who normally drives which riders.
 * Driver 5 (now ineligible) historically served the day-shift pool, so the planner has a real exclusion to handle.
 */
export const GROUPS: Record<string, { driver: number }> = {
  g_rao: { driver: 1 },
  g_shetty: { driver: 2 },
  g_maple: { driver: 3 },
  g_naidu: { driver: 4 },
  g_day: { driver: 5 },
  g_night: { driver: 4 },
  g_eve_e3: { driver: 2 },
  g_eve_e6: { driver: 1 },
};

// ---- Calendars and dates ---------------------------------------------------------------------------------------

export const SCHOOL_CALENDAR = [
  { id: "cal_school_holiday", date: "2026-12-03", type: "holiday" as const, note: "School Foundation Day", dismissalTime: null },
  { id: "cal_school_exam", date: "2026-12-07", type: "exam" as const, note: "Term exam day, early dismissal", dismissalTime: "12:00" },
  { id: "cal_school_half", date: "2026-12-10", type: "half_day" as const, note: "Staff training, half day", dismissalTime: "12:30" },
];
export const COMPANY_CALENDAR = [{ id: "cal_company_holiday", date: "2026-12-25", type: "holiday" as const, note: "Company year-end holiday", dismissalTime: null }];

export const ROSTER_RANGE = { start: "2026-11-01", end: "2026-12-31" };
/** Completed history covers these service dates (inclusive). Today in demo time is 2026-11-30. */
export const HISTORY_RANGE = { start: "2026-11-24", end: "2026-11-29" };
export const SUBSCRIPTION_START = "2026-11-01";
export const SKIPPED_DEMO = { child: "myra", date: "2026-11-26", direction: "return" as const };

// ---- Extra schools, employer and searchable addresses (for onboarding search and the service-area check) ---------

export const EXTRA_ORGS = [
  { id: "org_school_greenfield", type: "school" as const, name: "Greenfield Public School (fictional)", joinCode: null, place: { id: "pl_school_greenfield", label: "Greenfield Public School (fictional)", kind: "school" as const, address: "Main Gate, Greenfield Road", locality: "maple" as Locality, lat: 12.9438, lng: 77.6208 } },
  { id: "org_school_lakeside", type: "school" as const, name: "Lakeside Academy (fictional)", joinCode: null, place: { id: "pl_school_lakeside", label: "Lakeside Academy (fictional)", kind: "school" as const, address: "Lake Road Campus", locality: "lakeview" as Locality, lat: 12.9371, lng: 77.6094 } },
  { id: "org_company_northwind", type: "company" as const, name: "Northwind Logistics (fictional)", joinCode: "NORTH26", place: { id: "pl_company_northwind", label: "Northwind Logistics (fictional)", kind: "workplace" as const, address: "Depot Road Office", locality: "orchard" as Locality, lat: 12.9528, lng: 77.6215 } },
];
/** HR join code for the seeded Brightwave company. Demo placeholder, shown with a Demo label in the UI. */
export const BRIGHTWAVE_JOIN_CODE = "BRIGHT26";

export interface SearchablePlaceSeed {
  id: string;
  label: string;
  address: string;
  locality: string;
  lat: number;
  lng: number;
}
export const SEARCHABLE_PLACES: SearchablePlaceSeed[] = [
  { id: "sp_lakeview_park", label: "Lakeview Park main gate", address: "Lakeview Park, Lake Road", locality: "Lakeview Colony", lat: 12.9356, lng: 77.6048 },
  { id: "sp_lakeview_4th", label: "Lakeview Colony 4th Cross", address: "4th Cross, Lakeview Colony (sample address)", locality: "Lakeview Colony", lat: 12.9366, lng: 77.6074 },
  { id: "sp_lake_road_stop", label: "Lake Road bus stop", address: "Lake Road, Lakeview Colony", locality: "Lakeview Colony", lat: 12.9347, lng: 77.6038 },
  { id: "sp_maple_hall", label: "Maple Heights community hall", address: "Phase 1, Maple Heights", locality: "Maple Heights", lat: 12.9422, lng: 77.6182 },
  { id: "sp_maple_phase2", label: "Maple Heights Phase 2 gate", address: "Phase 2 entrance, Maple Heights", locality: "Maple Heights", lat: 12.9436, lng: 77.6209 },
  { id: "sp_maple_blockb", label: "Maple Heights Phase 1, Block B", address: "Block B, Phase 1, Maple Heights (sample address)", locality: "Maple Heights", lat: 12.9418, lng: 77.6168 },
  { id: "sp_temple_stop", label: "Temple Road bus stop", address: "Temple Road", locality: "Temple Road", lat: 12.9498, lng: 77.6107 },
  { id: "sp_temple_banyan", label: "Old Temple Road, near the banyan tree", address: "Old Temple Road", locality: "Temple Road", lat: 12.9511, lng: 77.6088 },
  { id: "sp_temple_ext", label: "Temple Road Extension, 2nd lane", address: "2nd lane, Temple Road Extension (sample address)", locality: "Temple Road", lat: 12.9503, lng: 77.6119 },
  { id: "sp_orchard_gate", label: "Orchard Enclave main gate", address: "Main Road, Orchard Enclave", locality: "Orchard Enclave", lat: 12.9472, lng: 77.6253 },
  { id: "sp_orchard_lane5", label: "Orchard Enclave Lane 5", address: "Lane 5, Orchard Enclave (sample address)", locality: "Orchard Enclave", lat: 12.9461, lng: 77.6268 },
  { id: "sp_orchard_park_gate", label: "Orchard Business Park south gate", address: "South gate, Orchard Business Park", locality: "Orchard Enclave", lat: 12.9556, lng: 77.6284 },
  // Outside the pilot service area: these send the user to the waitlist.
  { id: "sp_out_hillcrest", label: "Hillcrest Layout main road", address: "Hillcrest Layout (outside the pilot area)", locality: "Hillcrest Layout", lat: 12.978, lng: 77.63 },
  { id: "sp_out_northfield", label: "Northfield Apartments", address: "Northfield (outside the pilot area)", locality: "Northfield", lat: 12.99, lng: 77.605 },
  { id: "sp_out_riverside", label: "Riverside Colony", address: "Riverside Colony (outside the pilot area)", locality: "Riverside Colony", lat: 12.91, lng: 77.66 },
];

/** Families just outside the pilot area who asked for a school route (demand edge case). Fictitious. */
export const WAITLIST_SEED = [
  { name: "Meera Joshi", address: "5, Park View Road, Greenfield Layout", lat: 12.9768, lng: 77.6195, note: "Grade 3, needs a morning and afternoon ride" },
  { name: "Rohit Menon", address: "12, Greenfield 2nd Cross, Greenfield Layout", lat: 12.9771, lng: 77.6201, note: "Grade 5, would pool" },
  { name: "Anita Desai", address: "9, Greenfield Main Road, Greenfield Layout", lat: 12.9765, lng: 77.6198, note: "Grade 1" },
];
