/** The Rasta logo (public/logo.svg), with the word beside it when there is room. */
export function Logo({ size = 32, wordmark = true, className = "" }: { size?: number; wordmark?: boolean; className?: string }) {
  return (
    <span className={`inline-flex items-center gap-2 ${className}`}>
      <img src="/logo.svg" alt={wordmark ? "" : "Rasta"} width={size} height={size} className="rounded-[22%]" />
      {wordmark && <span className="text-lg font-bold text-ct-teal-dark">Rasta</span>}
    </span>
  );
}
