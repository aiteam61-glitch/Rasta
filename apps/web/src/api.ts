import { useCallback, useEffect, useState } from "react";

// In a production build the server also serves the web app, so the API is on the same address. In development it is on port 4000.
export const API_URL: string = import.meta.env.VITE_API_URL ?? (import.meta.env.PROD ? "" : "http://localhost:4000");

export interface ErrorDetail {
  path: string;
  message: string;
}

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public code: string,
    public details: ErrorDetail[] = [],
  ) {
    super(message);
  }
}

/** JSON fetch that always sends the session cookie and turns the server's error shape into ApiError. */
export async function api<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, {
      method: init.method ?? "GET",
      credentials: "include",
      headers: init.body === undefined ? undefined : { "content-type": "application/json" },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
  } catch {
    throw new ApiError("Can't reach the server. Check that it is running and try again.", 0, "network");
  }
  const json = (await res.json().catch(() => null)) as { error?: { code: string; message: string; details?: ErrorDetail[] } } | null;
  if (!res.ok) throw new ApiError(json?.error?.message ?? `Request failed (${res.status})`, res.status, json?.error?.code ?? "error", json?.error?.details ?? []);
  return json as T;
}

export interface FetchState<T> {
  data: T | null;
  error: ApiError | null;
  loading: boolean;
  reload: () => void;
}

/** `refreshKey` re-fetches when it changes, so a parent can refresh data after a change it knows about. */
export function useApi<T>(path: string, refreshKey = 0): FetchState<T> {
  const [tick, setTick] = useState(0);
  // The result remembers which request produced it, so "loading" is derived rather than set inside the effect.
  const [result, setResult] = useState<{ key: string; data: T | null; error: ApiError | null } | null>(null);
  const key = `${path}#${tick}#${refreshKey}`;

  useEffect(() => {
    let cancelled = false;
    api<T>(path)
      .then((data) => !cancelled && setResult({ key, data, error: null }))
      .catch((e: unknown) => !cancelled && setResult((prev) => ({ key, data: prev?.data ?? null, error: e instanceof ApiError ? e : new ApiError("Unexpected error", 0, "error") })));
    return () => {
      cancelled = true;
    };
  }, [path, key]);

  const reload = useCallback(() => setTick((t) => t + 1), []);
  return { data: result?.data ?? null, error: result?.key === key ? result.error : null, loading: result?.key !== key, reload };
}
