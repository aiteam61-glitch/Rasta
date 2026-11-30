import type { ReactNode } from "react";

export type StepState = "done" | "now" | "next";

export interface TimelineItem {
  key: string;
  label: ReactNode;
  /** A second line: the time it happened, or what is expected. */
  detail?: ReactNode;
  state: StepState;
  /** Something small on the right, such as a StatusChip or a planned time. */
  aside?: ReactNode;
}

const MARK: Record<StepState, { icon: string; dot: string; word: string }> = {
  done: { icon: "✔", dot: "border-ct-green bg-ct-green text-white", word: "Done" },
  now: { icon: "●", dot: "border-ct-amber bg-ct-amber text-ct-ink shadow-[0_0_0_5px_var(--amber-t)]", word: "Now" },
  next: { icon: "○", dot: "border-ct-line bg-ct-card text-ct-mute", word: "Next" },
};

/** A vertical progress list (the "steps" in the mockups). Each step has a marker, a word (Done, Now, Next) and its label: never colour alone. */
export function Timeline({ items, label, className = "" }: { items: TimelineItem[]; label: string; className?: string }) {
  return (
    <ol aria-label={label} className={`m-0 list-none p-0 ${className}`}>
      {items.map((it, i) => {
        const m = MARK[it.state];
        return (
          <li key={it.key} aria-current={it.state === "now" ? "step" : undefined} className="relative grid grid-cols-[22px_1fr_auto] items-start gap-3 py-2">
            <span aria-hidden="true" className={`mt-0.5 grid size-[22px] place-items-center rounded-full border-2 text-[11px] font-bold ${m.dot}`}>{m.icon}</span>
            <span>
              <span className={it.state === "now" ? "font-bold" : ""}>{it.label}</span>
              <span className="sr-only">: {m.word}</span>
              {it.detail && <small className="block text-ct-mute">{it.detail}</small>}
            </span>
            {it.aside ?? <span />}
            {i < items.length - 1 && <span aria-hidden="true" className="absolute left-[10px] top-[32px] -bottom-2 w-0.5 bg-ct-line" />}
          </li>
        );
      })}
    </ol>
  );
}
