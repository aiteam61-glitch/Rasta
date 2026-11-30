import type { ReactNode } from "react";

/**
 * Every status is words plus an icon, never colour alone, so `label` is required and each tone has a default icon.
 * progress  something is under way (amber)
 * ok        done or confirmed (green)
 * neutral   scheduled, waiting, or not applicable (grey)
 * warn      needs a look, nothing is wrong yet (amber, darker text)
 * urgent    RED. SOS and urgent alerts only, such as a handover that has locked or a route with nobody to drive it
 */
export type ChipTone = "progress" | "ok" | "neutral" | "warn" | "urgent";

const TONE: Record<ChipTone, { cls: string; icon: string }> = {
  progress: { cls: "bg-ct-amber-tint text-ct-warn-ink", icon: "➜" },
  ok: { cls: "bg-ct-green-tint text-ct-ok-ink", icon: "✔" },
  neutral: { cls: "bg-ct-line text-ct-mute", icon: "◷" },
  warn: { cls: "bg-ct-amber-tint text-ct-warn-ink", icon: "⚠" },
  urgent: { cls: "bg-ct-urgent-tint text-ct-urgent-ink", icon: "⛔" },
};

export function StatusChip({ tone = "neutral", label, icon, className = "" }: { tone?: ChipTone; label: string; icon?: ReactNode; className?: string }) {
  const t = TONE[tone];
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[13px] font-bold leading-tight ${t.cls} ${className}`}>
      <span aria-hidden="true">{icon ?? t.icon}</span>
      {label}
    </span>
  );
}
