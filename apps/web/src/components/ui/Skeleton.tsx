/** A grey placeholder bar while something loads. It shimmers, unless the person has asked their device to reduce motion. */
export function Skeleton({ className = "", style }: { className?: string; style?: React.CSSProperties }) {
  return <span aria-hidden="true" className={`skeleton block ${className}`} style={style} />;
}

export function SkeletonText({ lines = 3, className = "" }: { lines?: number; className?: string }) {
  return (
    <span aria-hidden="true" className={`grid gap-2 ${className}`}>
      {Array.from({ length: lines }, (_, i) => <Skeleton key={i} className="h-3.5" style={{ width: `${i === lines - 1 ? 60 : 100}%` }} />)}
    </span>
  );
}

export function SkeletonCard({ lines = 3 }: { lines?: number }) {
  return (
    <div aria-hidden="true" className="grid gap-3 rounded-ct border border-ct-line bg-ct-card p-4">
      <div className="flex items-center gap-3">
        <Skeleton className="size-11 rounded-full" />
        <Skeleton className="h-4 w-1/2" />
      </div>
      <SkeletonText lines={lines} />
    </div>
  );
}

/**
 * A whole screen's worth of placeholders, announced once as "Loading…" so a screen reader is not read a list of nothing.
 * `label` says what is loading, for example "Loading your rides".
 */
export function PageSkeleton({ label = "Loading…", cards = 3, className = "" }: { label?: string; cards?: number; className?: string }) {
  return (
    <div role="status" aria-busy="true" className={`grid gap-3.5 ${className}`}>
      <span className="sr-only">{label}</span>
      <Skeleton className="h-6 w-2/5" />
      {Array.from({ length: cards }, (_, i) => <SkeletonCard key={i} lines={i === 0 ? 2 : 3} />)}
    </div>
  );
}
