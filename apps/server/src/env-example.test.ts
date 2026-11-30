import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(import.meta.dirname, "../../..");
const read = (p: string) => readFileSync(path.join(root, p), "utf8");

/** Every environment variable the code reads is named in .env.example (set or commented out), so a new setting cannot go undocumented. */
describe(".env.example", () => {
  const example = read(".env.example");
  const documented = new Set([...example.matchAll(/^#?\s*([A-Z][A-Z0-9_]+)=/gm)].map((m) => m[1]));
  const used = new Set([
    ...[...read("apps/server/src/config.ts").matchAll(/process\.env\.([A-Z][A-Z0-9_]+)/g)].map((m) => m[1]),
    ...[...read("apps/server/src/simulator/cli.ts").matchAll(/process\.env\.([A-Z][A-Z0-9_]+)/g)].map((m) => m[1]),
    ...[...read("apps/web/src/api.ts").matchAll(/import\.meta\.env\.([A-Z][A-Z0-9_]+)/g)].map((m) => m[1]),
  ]);

  it("lists every variable the server, the simulator and the web app read", () => {
    expect(used.size).toBeGreaterThanOrEqual(10);
    // VITEST is set by the test runner, and PROD/DEV/MODE are Vite built-ins: none of them is a setting.
    for (const name of [...used].filter((n) => !["VITEST", "PROD", "DEV", "MODE", "BASE_URL", "SSR"].includes(n!))) expect(documented.has(name), `${name} is missing from .env.example`).toBe(true);
  });

  it("gives each variable a comment", () => {
    const lines = example.split(/\r?\n/);
    lines.forEach((line, i) => {
      if (/^#?\s*[A-Z][A-Z0-9_]+=/.test(line)) {
        let j = i - 1;
        while (j >= 0 && lines[j]!.trim() === "") j--;
        expect(lines[j]?.startsWith("#"), `${line.trim()} has no comment above it`).toBe(true);
      }
    });
  });

  it("holds no real secret: only public demo values, and the gitignore keeps real .env files out", () => {
    expect(example).not.toMatch(/(sk-[A-Za-z0-9]{16,}|AKIA[0-9A-Z]{12,}|ghp_|BEGIN [A-Z ]*PRIVATE KEY)/);
    const ignore = read(".gitignore");
    expect(ignore).toMatch(/^\.env$/m);
    expect(ignore).toMatch(/^\.env\.\*$/m);
    expect(ignore).toMatch(/^!\.env\.example$/m);
    expect(ignore).toMatch(/^node_modules\/$/m);
    expect(ignore).toMatch(/^\*\.db$/m);
    expect(ignore).toMatch(/^dist\/$/m);
  });
});
