import { useState } from "react";

const KEY = "rasta.driver.dark";

/** Dark mode for the driver app, remembered on this device. Falls back to the system setting. Storage can fail, so every access is guarded. */
export function useDriverDark(): [boolean, () => void] {
  const [dark, setDark] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem(KEY);
      if (saved !== null) return saved === "1";
    } catch {
      /* storage unavailable: use the system setting */
    }
    return typeof window !== "undefined" && window.matchMedia?.("(prefers-color-scheme: dark)").matches === true;
  });
  const toggle = () =>
    setDark((d) => {
      const next = !d;
      try {
        localStorage.setItem(KEY, next ? "1" : "0");
      } catch {
        /* ignore */
      }
      return next;
    });
  return [dark, toggle];
}
