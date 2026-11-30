import { createServer } from "node:http";
import { createApp } from "./app.js";
import { attachSocket } from "./socket.js";
import { config } from "./config.js";

const app = createApp();
const httpServer = createServer(app);
attachSocket(httpServer);

httpServer.listen(config.port, () => {
  console.log(`[server] listening on http://localhost:${config.port}`);
});
