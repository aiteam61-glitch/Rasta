/** Visible label required on anything simulated (CLAUDE.md). */
export function DemoBadge({ children = "Demo" }: { children?: string }) {
  return <span className="mr-2 inline-block rounded bg-amber-200 px-2 py-0.5 text-xs font-semibold uppercase text-amber-900">{children}</span>;
}
