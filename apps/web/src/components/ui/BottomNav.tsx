import type { ReactNode } from "react";
import { NavLink } from "react-router-dom";

export interface NavItem {
  to: string;
  label: string;
  /** Decorative: the label says it. */
  icon: ReactNode;
  /** An unread count, shown as a number and read out. */
  badge?: number;
}

/** The bottom bar on a phone (mockup `.nav`). Only list screens that exist: a tab that goes nowhere is a dead button. */
export function BottomNav({ items, label }: { items: NavItem[]; label: string }) {
  return (
    <nav aria-label={label} className="bottom-nav">
      {items.map((it) => (
        <NavLink key={it.to} to={it.to} end>
          <span className="nav-icon" aria-hidden="true">{it.icon}</span>
          <span>
            {it.label}
            {it.badge ? <span className="badge ml-1" aria-label={`${it.badge} unread`}>{it.badge}</span> : null}
          </span>
        </NavLink>
      ))}
    </nav>
  );
}
