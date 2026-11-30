import { Link, Outlet } from "react-router-dom";
import type { AppArea } from "@rasta/shared";

export function AreaLayout({ area, title }: { area: AppArea; title: string }) {
  return (
    <div className="min-h-screen" data-area={area}>
      <header className="flex items-center justify-between border-b border-slate-200 bg-white px-4 py-3">
        <span className="text-lg font-semibold text-teal-800">Rasta · {title}</span>
        <Link to="/login" className="inline-flex min-h-11 items-center px-3 text-sm text-teal-800 underline">
          Switch role
        </Link>
      </header>
      <main className="mx-auto max-w-5xl p-4">
        <Outlet />
      </main>
    </div>
  );
}
