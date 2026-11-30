import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { APP_AREAS } from "@rasta/shared";

const API_URL = import.meta.env.VITE_API_URL ?? "http://localhost:4000";

type Health = "checking" | "up" | "down";

export function Login() {
  const [health, setHealth] = useState<Health>("checking");

  useEffect(() => {
    const controller = new AbortController();
    fetch(`${API_URL}/health`, { signal: controller.signal })
      .then((r) => setHealth(r.ok ? "up" : "down"))
      .catch((e: unknown) => {
        if (!(e instanceof DOMException && e.name === "AbortError")) setHealth("down");
      });
    return () => controller.abort();
  }, []);

  return (
    <main className="mx-auto max-w-md p-6">
      <h1 className="text-2xl font-semibold text-teal-800">Rasta</h1>
      <p className="mt-1 text-slate-600">Your daily commute, planned in advance.</p>

      <div className="mt-6 rounded-lg border border-amber-300 bg-amber-50 p-4">
        <p className="font-medium">
          <span className="mr-2 rounded bg-amber-200 px-2 py-0.5 text-xs uppercase">Demo</span>
          Sign-in is not built yet
        </p>
        <p className="mt-1 text-sm text-slate-700">
          Demo login and role sessions arrive with the identity milestone. Until then these links only open each area
          for development and do not authenticate you.
        </p>
      </div>

      <ul className="mt-4 space-y-2">
        {APP_AREAS.map((area) => (
          <li key={area}>
            <Link
              to={`/${area}`}
              className="flex min-h-11 items-center rounded-lg border border-slate-300 bg-white px-4 capitalize hover:border-teal-700"
            >
              Open {area} area
            </Link>
          </li>
        ))}
      </ul>

      <p className="mt-6 text-sm text-slate-600" role="status">
        Server:{" "}
        {health === "checking" ? "checking…" : health === "up" ? "✔ reachable" : "✖ not reachable (is npm run dev running?)"}
      </p>
    </main>
  );
}
