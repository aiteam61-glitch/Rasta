import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/index.ts"],
  format: ["esm"],
  target: "node20",
  clean: true,
  // @rasta/shared ships TypeScript source, so bundle it into the server output
  noExternal: ["@rasta/shared"],
  // better-sqlite3 is a native module and must stay external
  external: ["better-sqlite3"],
});
