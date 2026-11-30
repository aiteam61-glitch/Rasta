import { createServer } from "node:http";
import { createApp } from "./app.js";
import { config } from "./config.js";
import { openDatabase, runMigrations } from "./db/client.js";
import { resetAndSeed } from "./db/reset.js";
import { startNightlyJob } from "./jobs/nightly.js";
import { attachLive } from "./modules/tracking/gateway.js";
import { createLiveBus } from "./modules/tracking/live-bus.js";

const handle = openDatabase();
runMigrations(handle);

// First run in demo mode: load the deterministic seed so the app works out of the box.
const userCount = (handle.sqlite.prepare("SELECT COUNT(*) AS c FROM users").get() as { c: number }).c;
if (config.demoMode && userCount === 0) {
  resetAndSeed(handle);
  console.log("[server] empty database detected, loaded demo seed");
}

const bus = createLiveBus();
const app = createApp(handle, bus);
const httpServer = createServer(app);
const live = attachLive(httpServer, handle, bus);

const nightlyJob = startNightlyJob(handle, bus);
httpServer.on("close", () => {
  nightlyJob?.stop();
  live.close();
});

httpServer.listen(config.port, () => {
  console.log(`[server] listening on http://localhost:${config.port} (demo mode: ${config.demoMode})`);
});
