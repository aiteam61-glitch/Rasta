import type { AppArea } from "@rasta/shared";

const COPY: Record<AppArea, string> = {
  rider: "Rider home: next commute, driver and trip status will appear here.",
  driver: "Driver today: assigned route and next action will appear here.",
  ops: "Operations overview: live trips, planner and exceptions will appear here.",
};

export function AreaHome({ area }: { area: AppArea }) {
  return (
    <section>
      <h1 className="text-2xl font-semibold">Coming in a later milestone</h1>
      <p className="mt-2 text-slate-600">{COPY[area]}</p>
    </section>
  );
}
