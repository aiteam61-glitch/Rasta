/** Minimal in-memory fixed-window limiter for the OTP endpoints (PRD: rate limits on OTP endpoints). */
export function createRateLimiter(max: number, windowMs: number) {
  const hits = new Map<string, { count: number; resetAt: number }>();
  return {
    /** Returns true when the call is allowed. */
    take(key: string): boolean {
      const t = Date.now();
      const entry = hits.get(key);
      if (!entry || entry.resetAt <= t) {
        hits.set(key, { count: 1, resetAt: t + windowMs });
        return true;
      }
      entry.count += 1;
      return entry.count <= max;
    },
    reset(): void {
      hits.clear();
    },
  };
}
