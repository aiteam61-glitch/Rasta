import type { ButtonHTMLAttributes, ReactNode } from "react";
import { Link, type LinkProps } from "react-router-dom";

/**
 * Variants:
 * primary  the one main action on a screen (teal)
 * alt      a secondary action (soft teal)
 * outline  a serious but not urgent action, such as "Can't do this trip" (neutral border)
 * quiet    a text-style action
 * sos      RED. Only for SOS and urgent actions. Never use it for "delete" or "cancel".
 */
export type ButtonVariant = "primary" | "alt" | "outline" | "quiet" | "sos";

const VARIANT: Record<ButtonVariant, string> = {
  primary: "bg-ct-teal text-ct-on-teal",
  alt: "bg-ct-tint text-ct-teal-dark",
  outline: "border-2 border-ct-line bg-ct-card text-ct-ink",
  quiet: "bg-transparent text-ct-teal-dark underline",
  sos: "bg-ct-urgent text-white",
};

const BASE =
  "inline-flex min-h-12 items-center justify-center gap-2 rounded-ct-btn px-4 py-3 text-center font-bold no-underline cursor-pointer " +
  "focus-visible:outline-[3px] focus-visible:outline-offset-2 focus-visible:outline-ct-amber disabled:cursor-not-allowed disabled:opacity-50";

interface Shared {
  variant?: ButtonVariant;
  /** Full width (the default on phones) or sized to its text. */
  inline?: boolean;
  /** A short icon shown before the label. Decorative: the label says everything. */
  icon?: ReactNode;
  children: ReactNode;
  className?: string;
}

const classes = (v: ButtonVariant, inline?: boolean, extra?: string) => [BASE, VARIANT[v], inline ? "" : "w-full", extra ?? ""].join(" ").trim();

interface ButtonProps extends Shared, Omit<ButtonHTMLAttributes<HTMLButtonElement>, "className" | "children"> {
  /** Shows the loading label and blocks a second press while a request is in flight. */
  loading?: boolean;
  loadingLabel?: string;
  /** A disabled button has to say why, in words, right below it. There are no silent dead buttons. */
  whyDisabled?: string;
}

export function Button({ variant = "primary", inline, icon, loading, loadingLabel = "Saving…", whyDisabled, children, className, disabled, type = "button", ...rest }: ButtonProps) {
  const off = disabled || loading;
  const hint = disabled && whyDisabled ? `${rest.id ?? "btn"}-why` : undefined;
  return (
    <>
      <button type={type} disabled={off} aria-busy={loading || undefined} aria-describedby={hint} className={classes(variant, inline, className)} {...rest}>
        {icon && <span aria-hidden="true">{icon}</span>}
        {loading ? loadingLabel : children}
      </button>
      {hint && <small id={hint} className="block text-ct-mute">{whyDisabled}</small>}
    </>
  );
}

/** A link that looks like a button: for moving to another screen. */
export function ButtonLink({ variant = "primary", inline, icon, children, className, ...rest }: Shared & Omit<LinkProps, "className" | "children">) {
  return (
    <Link className={classes(variant, inline, className)} {...rest}>
      {icon && <span aria-hidden="true">{icon}</span>}
      {children}
    </Link>
  );
}
