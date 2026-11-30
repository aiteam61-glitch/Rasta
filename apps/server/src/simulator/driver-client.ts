import { io, type Socket } from "socket.io-client";
import { SOCKET_EVENTS, type DriverActionRequest, type DriverActionResult, type DriverRoutesResponse, type LatLng, type LocationMessage } from "@rasta/shared";

type FetchFn = typeof fetch;

export interface LocationAck {
  ok: boolean;
  code?: string;
  message?: string;
  receivedAt?: string;
  geofence?: { stopSeq: number; distanceMeters: number; message: string } | null;
}

/**
 * A driver's phone, minus the phone. It signs in as a driver, reads that driver's own routes, performs the driver's own actions
 * and sends locations with the very same socket event a real driver app uses.
 * It talks to the server only. It never touches a rider screen or any rider endpoint: riders see what the server broadcasts.
 */
export class DriverClient {
  private cookie = "";
  private socket: Socket | null = null;

  constructor(
    private apiUrl: string,
    private fetchFn: FetchFn = fetch,
  ) {}

  /** Demo sign-in as a seeded driver, labelled Demo everywhere it is used. */
  async signIn(userId: string): Promise<void> {
    const res = await this.fetchFn(`${this.apiUrl}/auth/demo-login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ userId }) });
    if (!res.ok) throw new Error(`Sign-in as ${userId} failed (${res.status}). Is the server running in demo mode?`);
    const set = res.headers.getSetCookie?.()[0] ?? res.headers.get("set-cookie");
    if (!set) throw new Error("The server did not start a session.");
    this.cookie = set.split(";")[0]!;
  }

  private async api<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
    const res = await this.fetchFn(`${this.apiUrl}${path}`, {
      method: init.method ?? "GET",
      headers: { cookie: this.cookie, ...(init.body === undefined ? {} : { "content-type": "application/json" }) },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
    const json = (await res.json().catch(() => null)) as { error?: { code?: string; message?: string } } | null;
    if (!res.ok) throw Object.assign(new Error(json?.error?.message ?? `Request failed (${res.status})`), { status: res.status, code: json?.error?.code });
    return json as T;
  }

  routes(): Promise<DriverRoutesResponse> {
    return this.api("/api/driver/routes");
  }
  async waypoints(routeId: string): Promise<LatLng[]> {
    return (await this.api<{ waypoints: LatLng[] }>(`/api/driver/routes/${routeId}/waypoints`)).waypoints;
  }
  act(routeId: string, body: DriverActionRequest): Promise<DriverActionResult> {
    return this.api(`/api/driver/routes/${routeId}/actions`, { method: "POST", body });
  }

  connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      const s = io(this.apiUrl, { extraHeaders: { cookie: this.cookie }, transports: ["websocket"], reconnection: true });
      this.socket = s;
      s.once("connect", () => resolve());
      s.once("connect_error", (e) => reject(new Error(`Could not connect to the live channel: ${e.message}`)));
    });
  }

  /** Sends one position and waits for the server's verdict. */
  sendLocation(msg: Omit<LocationMessage, "source"> & { source?: "device" | "simulator" }): Promise<LocationAck> {
    return new Promise((resolve) => {
      if (!this.socket) return resolve({ ok: false, code: "not_connected", message: "Not connected." });
      this.socket.timeout(5000).emit(SOCKET_EVENTS.driverLocation, msg, (err: Error | null, ack: LocationAck) => resolve(err ? { ok: false, code: "timeout", message: "The server did not answer." } : ack));
    });
  }

  onArrivalPrompt(fn: (p: { routePlanId: string; stopSeq: number; distanceMeters: number; message: string }) => void): void {
    this.socket?.on(SOCKET_EVENTS.arrivalPrompt, fn);
  }

  close(): void {
    this.socket?.close();
    this.socket = null;
  }
}
