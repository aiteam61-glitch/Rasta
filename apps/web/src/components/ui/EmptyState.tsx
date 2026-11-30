import type { ReactNode } from "react";

/** A friendly "nothing here yet": what this is, why it is empty, and what to do next. Never a blank box. */
export function EmptyState({ icon = "🌿", title, children, action, className = "" }: { icon?: ReactNode; title: string; children?: ReactNode; action?: ReactNode; className?: string }) {
  return (
    <div role="status" className={`grid justify-items-center gap-2 rounded-ct border border-dashed border-ct-line bg-ct-card p-6 text-center ${className}`}>
      <span aria-hidden="true" className="grid size-12 place-items-center rounded-full bg-ct-tint text-2xl">{icon}</span>
      <p className="m-0 text-[17px] font-bold">{title}</p>
      {children && <div className="max-w-sm text-ct-mute">{children}</div>}
      {action && <div className="mt-1 w-full max-w-xs">{action}</div>}
    </div>
  );
}
