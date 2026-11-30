/** "Last updated 20 seconds ago", then minutes once it has been a while. */
export function lastUpdated(seconds: number): string {
  if (seconds < 90) return `Last updated ${seconds} second${seconds === 1 ? "" : "s"} ago`;
  const m = Math.round(seconds / 60);
  return `Last updated ${m} minute${m === 1 ? "" : "s"} ago`;
}
