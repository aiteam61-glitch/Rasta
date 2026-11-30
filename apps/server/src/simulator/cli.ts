import { DEFAULT_SIM_OPTIONS, runSimulation } from "./run.js";

/**
 * npm run simulate -- [options]
 *   --driver <userId>   seeded driver to sign in as (default usr_drv_1)
 *   --route <routeId>   a specific route (default: the driver's route under way, else today's first)
 *   --api <url>         server address (default http://localhost:4000)
 *   --interval <ms>     time between locations (default 3000)
 *   --speed <km/h>      driving speed (default 40)
 *   --auto              also start the route and press Arrived / Boarded / Dropped like a driver would
 *   --max-minutes <n>   stop after this long (default 60)
 * Without --auto, start the route in the driver app (/driver) and this streams its location.
 * Everything it sends is simulated and labelled Demo; it is not real safety monitoring.
 */
function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
const flag = (name: string) => process.argv.includes(`--${name}`);

if (flag("help")) {
  console.log("Usage: npm run simulate -- [--driver usr_drv_1] [--route id] [--api http://localhost:4000] [--interval 3000] [--speed 40] [--auto] [--max-minutes 60]");
  process.exit(0);
}

const stamp = () => new Date().toLocaleTimeString("en-GB");
runSimulation({
  ...DEFAULT_SIM_OPTIONS,
  apiUrl: arg("api") ?? process.env.API_URL ?? "http://localhost:4000",
  userId: arg("driver") ?? DEFAULT_SIM_OPTIONS.userId,
  ...(arg("route") ? { routeId: arg("route")! } : {}),
  intervalMs: Number(arg("interval") ?? DEFAULT_SIM_OPTIONS.intervalMs),
  speedKmph: Number(arg("speed") ?? DEFAULT_SIM_OPTIONS.speedKmph),
  auto: flag("auto"),
  maxSeconds: Number(arg("max-minutes") ?? 60) * 60,
  log: (m) => console.log(`[sim ${stamp()}] ${m}`),
})
  .then((s) => {
    console.log(`[sim] done: ${s.reason} ${s.accepted} locations accepted, ${s.rejected} rejected, actions: ${s.actions.join(", ") || "none"}`);
    process.exit(s.completed || s.accepted > 0 ? 0 : 1);
  })
  .catch((e: Error) => {
    console.error(`[sim] ${e.message}`);
    process.exit(1);
  });
