import type { ElementType, HTMLAttributes, ReactNode } from "react";

/**
 * Variants:
 * default  a white card
 * hero     the teal card at the top of a screen (the next ride)
 * tint     a soft teal card for calm reassurance
 * notice   amber: something to read, not to panic about
 * alert    RED: SOS and urgent alerts only
 */
export type CardVariant = "default" | "hero" | "tint" | "notice" | "alert";

const VARIANT: Record<CardVariant, string> = {
  default: "border border-ct-line bg-ct-card text-ct-ink",
  hero: "border-0 bg-ct-teal text-ct-on-teal",
  tint: "border border-ct-line bg-ct-tint text-ct-ink",
  notice: "border border-ct-amber bg-ct-amber-tint text-ct-warn-ink",
  alert: "border-2 border-ct-urgent bg-ct-urgent-tint text-ct-urgent-ink",
};

interface Props extends Omit<HTMLAttributes<HTMLElement>, "title"> {
  as?: ElementType;
  variant?: CardVariant;
  /** Renders a heading. Use `headingLevel` so the page outline stays in order. */
  title?: ReactNode;
  headingLevel?: 2 | 3;
  /** Something small and right-aligned beside the title, such as a StatusChip. */
  aside?: ReactNode;
  children?: ReactNode;
}

export function Card({ as: Tag = "section", variant = "default", title, headingLevel = 2, aside, className = "", children, ...rest }: Props) {
  const H = headingLevel === 2 ? "h2" : "h3";
  return (
    <Tag className={`grid gap-2.5 rounded-ct p-4 ${VARIANT[variant]} ${className}`} {...rest}>
      {(title || aside) && (
        <div className="flex items-center justify-between gap-3">
          {title && <H className="m-0 text-[17px] font-bold">{title}</H>}
          {aside}
        </div>
      )}
      {children}
    </Tag>
  );
}
