import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // Read VITE_* settings from the repository root's .env, the same file the server uses. Only VITE_ names reach the browser.
  envDir: "../..",
  server: { port: 5173 },
});
