/* eslint-disable @typescript-eslint/no-explicit-any */
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { config } from "./config.js";
import { qrPayloadFor, riderIdFromQr, secretMatches, hashSecret } from "./modules/handover/secrets.js";
import { connectSocket, makeClient, signInAs, startTestServer, type Api, type TestServer, type TestSocket } from "./test-utils.js";

let ts: TestServer;
let ops: Api;
const open: TestSocket[] = [];
beforeAll(async () => {
  ts = await startTestServer();
});
afterAll(() => ts.live.close());
beforeEach(async () => {
  ts.reseed();
  ops = await signInAs(ts.base, "usr_ops_1");
});
afterEach(() => {
  for (const s of open.splice(0)) s.close();
});

const sql = <T = Record<string, any>>(q: string, ...a: unknown[]) => ts.handle.sqlite.prepare(q).all(...a) as T[];
const count = (q: string, ...a: unknown[]) => (sql<{ c: number }>(q, ...a)[0] as { c: number }).c;
const state = (tripId: string) => (sql<{ state: string }>("SELECT state FROM trips WHERE id = ?", tripId)[0] as { state: string }).state;
const act = (api: Api, routeId: string, body: Record<string, unknown>) => api("POST", `/api/driver/routes/${routeId}/actions`, { idempotencyKey: randomUUID(), ...body });
const view = async (api: Api, routeId: string) => (await api("GET", "/api/driver/routes")).json.routes.find((r: any) => r.id === routeId);
/** The handover block for a child, from the home drop-off stop (the school-gate stop lists the child too, without one). */
const handoverOf = (v: any, tripId: string) => v.stops.filter((x: any) => x.stopType === "dropoff" && x.kind === "home").flatMap((x: any) => x.riders).find((r: any) => r.tripId === tripId)?.handover;
const verify = (api: Api, routeId: string, body: Record<string, unknown>) => api("POST", `/api/driver/routes/${routeId}/handover/verify`, body);
const ho = (api: Api, routeId: string, path: string, body: Record<string, unknown>) => api("POST", `/api/driver/routes/${routeId}/handover/${path}`, body);

async function plan() {
  const r = await ops("POST", "/api/ops/planner/run?date=2026-11-30");
  expect(r.status).toBe(200);
  return r.json;
}
const routeOf = (run: any, rider: string, direction: string) => run.routes.find((r: any) => r.direction === direction && r.stops.some((s: any) => s.riderName === rider));

/** Drives a return route until the vehicle is about to arrive at the first child's home. Returns that child's trip. */
async function toFirstHome(route: any, driver: Api, opts: { arrive?: boolean } = {}) {
  expect((await act(driver, route.id, { action: "start" })).status).toBe(200);
  for (let i = 0; i < 20; i++) {
    const v = await view(driver, route.id);
    const p = v.next.primary;
    const stop = v.stops[v.next.stopSeq];
    if (stop.kind === "home" && stop.stopType === "dropoff" && p.action === "arrive") {
      if (opts.arrive !== false) expect((await act(driver, route.id, { action: "arrive", tripIds: p.tripIds })).status).toBe(200);
      return { tripId: p.tripIds[0] as string, firstName: stop.riders.find((r: any) => r.tripId === p.tripIds[0]).firstName as string, stop };
    }
    expect((await act(driver, route.id, { action: p.action, tripIds: p.tripIds })).status).toBe(200);
  }
  throw new Error("never reached a home");
}
async function aaravReturn(opts: { arrive?: boolean } = {}) {
  const run = await plan();
  const route = routeOf(run, "Aarav Rao", "return");
  const driver = await signInAs(ts.base, "usr_drv_1");
  const at = await toFirstHome(route, driver, opts);
  return { route, driver, ...at };
}
const smsFor = (tripId: string) => sql<{ to_phone: string; body: string; guardian_id: string }>("SELECT to_phone, body, guardian_id FROM sms_messages WHERE trip_id = ? ORDER BY rowid", tripId);
const codeOf = (body: string) => /Handover code: (\d{4})/.exec(body)?.[1] as string;
const codeFor = (tripId: string, phone?: string) => codeOf((phone ? smsFor(tripId).find((m) => m.to_phone === phone) : smsFor(tripId)[0])!.body);
const wrongCode = (right: string) => (right === "0000" ? "1111" : "0000");
const socketFor = async (userId: string) => {
  const s = await connectSocket(ts.base, (await signInAs(ts.base, userId)).cookie());
  open.push(s);
  return s;
};

describe("secrets and the ID card QR", () => {
  it("hashes codes with a salt and never matches a different code", () => {
    const h = hashSecret("4821");
    expect(h).not.toContain("4821");
    expect(secretMatches("4821", h)).toBe(true);
    expect(secretMatches("4822", h)).toBe(false);
    expect(hashSecret("4821")).not.toBe(h); // a fresh salt each time
  });
  it("signs the QR payload, so an altered or invented code is refused", () => {
    const p = qrPayloadFor("rdr_aarav");
    expect(riderIdFromQr(p)).toBe("rdr_aarav");
    expect(riderIdFromQr(p.replace("rdr_aarav", "rdr_anika"))).toBeNull();
    expect(riderIdFromQr(p.slice(0, -1) + (p.endsWith("0") ? "1" : "0"))).toBeNull();
    expect(riderIdFromQr("rasta:child:rdr_aarav.000000000000")).toBeNull();
    expect(riderIdFromQr("hello")).toBeNull();
  });
});

describe("boarding: tap the name, or scan the ID card", () => {
  it("serves a signed QR code for each child to their own family only", async () => {
    const rao = await signInAs(ts.base, "usr_parent_rao");
    const card = (await rao("GET", "/api/rider/children/rdr_aarav/id-card")).json;
    expect(card).toMatchObject({ riderId: "rdr_aarav", name: "Aarav Rao", payload: qrPayloadFor("rdr_aarav") });
    expect(card.qr).toMatch(/^data:image\/svg\+xml;base64,/);
    expect(Buffer.from(card.qr.split(",")[1], "base64").toString()).toContain("<svg");
    expect((await (await signInAs(ts.base, "usr_parent_iyer"))("GET", "/api/rider/children/rdr_aarav/id-card")).status).toBe(404);
    expect((await makeClient(ts.base)("GET", "/api/rider/children/rdr_aarav/id-card")).status).toBe(401);
  });

  it("boards a child by scanning the ID card, the same way as a tap, and records how", async () => {
    const run = await plan();
    const route = routeOf(run, "Aarav Rao", "outbound");
    const d1 = await signInAs(ts.base, "usr_drv_1");
    await act(d1, route.id, { action: "start" });
    const scan = (payload: string, key = randomUUID(), api = d1) => api("POST", `/api/driver/routes/${route.id}/scan`, { payload, idempotencyKey: key });

    // Not yet arrived: the state machine refuses, whatever is scanned.
    expect((await scan(qrPayloadFor("rdr_aarav"))).status).toBe(409);
    const v = await view(d1, route.id);
    const [first] = v.next.primary.tripIds as string[];
    await act(d1, route.id, { action: "arrive", tripIds: [first] });
    const riderId = sql<any>("SELECT rider_id FROM trips WHERE id = ?", first)[0].rider_id as string;

    expect((await scan("not a code at all")).json.error.code).toBe("invalid_qr");
    expect((await scan(qrPayloadFor(riderId).replace(/.$/, "x"))).status).toBe(422); // tampered signature
    expect((await scan(qrPayloadFor("rdr_kabir"))).json.error.code).toBe("child_not_on_route");
    expect((await scan(qrPayloadFor(riderId), randomUUID(), await signInAs(ts.base, "usr_drv_2"))).status).toBe(404); // not their route

    const key = randomUUID();
    const ok = await scan(qrPayloadFor(riderId), key);
    expect(ok.status).toBe(200);
    expect(ok.json.riderName).toMatch(/Aarav|Anika/);
    expect(state(first)).toBe("boarded");
    const ev = sql<any>("SELECT payload, actor_user_id FROM trip_events WHERE trip_id = ? AND type = 'boarded'", first)[0];
    expect(JSON.parse(ev.payload)).toMatchObject({ boardedBy: "qr" });
    expect(ev.actor_user_id).toBe("usr_drv_1");
    // A retry with the same key records nothing new.
    expect((await scan(qrPayloadFor(riderId), key)).json.replayed).toBe(true);
    expect(count("SELECT COUNT(*) c FROM trip_events WHERE trip_id = ? AND type = 'boarded'", first)).toBe(1);
    // Tapping the name still works for the next child, and is recorded as a tap.
    const v2 = await view(d1, route.id);
    const p2 = v2.next.primary;
    await act(d1, route.id, { action: p2.action, tripIds: p2.tripIds });
    if (p2.action === "arrive") await act(d1, route.id, { action: "board", tripIds: p2.tripIds });
  });

  it("only drivers can scan", async () => {
    const run = await plan();
    const route = routeOf(run, "Aarav Rao", "outbound");
    const body = { payload: qrPayloadFor("rdr_aarav"), idempotencyKey: randomUUID() };
    expect((await (await signInAs(ts.base, "usr_parent_rao"))("POST", `/api/driver/routes/${route.id}/scan`, body)).status).toBe(403);
    expect((await ops("POST", `/api/driver/routes/${route.id}/scan`, body)).status).toBe(403);
    expect((await makeClient(ts.base)("POST", `/api/driver/routes/${route.id}/scan`, body)).status).toBe(401);
  });
});

describe("guardians: priority, photo, phone and the handover rule", () => {
  it("lists guardians in call order with photos, and lets the parent add, edit, reorder and remove them", async () => {
    const rao = await signInAs(ts.base, "usr_parent_rao");
    const list = async () => (await rao("GET", "/api/rider/children")).json.children.find((c: any) => c.riderId === "rdr_aarav");
    const before = await list();
    expect(before.guardians.map((g: any) => [g.name, g.priority, g.hasPhone, g.isAccountHolder])).toEqual([["Sunita Rao", 1, true, true], ["Kamala Rao", 2, true, false]]);
    expect(before.guardians.every((g: any) => g.photo?.startsWith("data:image/"))).toBe(true);
    expect(before.handoverRule).toBe("code_required");

    // Add a guardian with no phone (they will use a receiver card).
    const added = await rao("POST", "/api/rider/children/rdr_aarav/guardians", { name: "Meena Devi", relation: "Neighbour", phone: "", authorisedHandover: true });
    expect(added.status).toBe(200);
    const meena = added.json.guardians.find((g: any) => g.name === "Meena Devi");
    expect(meena).toMatchObject({ priority: 3, hasPhone: false, authorisedHandover: true });
    expect(meena.photo).toMatch(/^data:image\/svg/); // an initials placeholder until a photo is added

    // A real photo, and a bad one.
    const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==";
    expect((await rao("PATCH", `/api/rider/children/rdr_aarav/guardians/${meena.id}`, { photo: png, phone: "98450 11223" })).json.guardians.find((g: any) => g.id === meena.id)).toMatchObject({ photo: png, phone: "+919845011223", hasPhone: true });
    expect((await rao("PATCH", `/api/rider/children/rdr_aarav/guardians/${meena.id}`, { photo: "http://evil.example/x.png" })).status).toBe(400);
    expect((await rao("POST", "/api/rider/children/rdr_aarav/guardians", { name: "X", relation: "Aunt" })).status).toBe(400);
    expect((await rao("POST", "/api/rider/children/rdr_aarav/guardians", { name: "Bad Phone", relation: "Aunt", phone: "123" })).status).toBe(400);

    // Reorder: the call order changes.
    const ids = (await list()).guardians.map((g: any) => g.id) as string[];
    const reordered = await rao("POST", "/api/rider/children/rdr_aarav/guardians/reorder", { order: [ids[2], ids[1], ids[0]] });
    expect(reordered.json.guardians.map((g: any) => [g.name, g.priority])).toEqual([["Meena Devi", 1], ["Kamala Rao", 2], ["Sunita Rao", 3]]);
    expect((await rao("POST", "/api/rider/children/rdr_aarav/guardians/reorder", { order: [ids[0]] })).status).toBe(422); // must name everyone

    // Remove one: the order closes up. The account holder cannot be removed.
    expect((await rao("DELETE", `/api/rider/children/rdr_aarav/guardians/${ids[0]}`)).json.error.code).toBe("account_holder");
    const removed = await rao("DELETE", `/api/rider/children/rdr_aarav/guardians/${meena.id}`);
    expect(removed.json.guardians.map((g: any) => [g.name, g.priority])).toEqual([["Kamala Rao", 1], ["Sunita Rao", 2]]);
    expect(count("SELECT COUNT(*) c FROM audit_logs WHERE action LIKE 'guardian.%'")).toBeGreaterThanOrEqual(4);
  });

  it("keeps at least one authorised guardian, and shows another family's child as not found", async () => {
    const rao = await signInAs(ts.base, "usr_parent_rao");
    const g = (await rao("GET", "/api/rider/children")).json.children.find((c: any) => c.riderId === "rdr_aarav").guardians;
    await rao("PATCH", `/api/rider/children/rdr_aarav/guardians/${g[1].id}`, { authorisedHandover: false });
    const last = await rao("PATCH", `/api/rider/children/rdr_aarav/guardians/${g[0].id}`, { authorisedHandover: false });
    expect(last.status).toBe(422);
    expect(last.json.error.code).toBe("no_authorised_guardian");

    const iyer = await signInAs(ts.base, "usr_parent_iyer");
    for (const [m, u, b] of [["GET", "/id-card"], ["POST", "/guardians", { name: "Intruder", relation: "Aunt", phone: "" }], ["PUT", "/handover-rule", { rule: "code_or_photo" }]] as const) {
      const url = u === "/handover-rule" ? `/api/rider/children/rdr_aarav${u}` : `/api/rider/children/rdr_aarav${u}`;
      expect((await iyer(m, url, b)).status, `${m} ${u}`).toBe(404);
    }
    expect((await iyer("GET", "/api/rider/children")).json.children.map((c: any) => c.name)).toEqual(["Myra Iyer"]);
    expect(count("SELECT COUNT(*) c FROM guardians WHERE name = 'Intruder'")).toBe(0);
  });

  it("a guardian with their own account can see the child but not change who may collect them", async () => {
    ts.handle.sqlite.prepare("INSERT INTO users (id, phone, name, role, organisation_id, active, created_at) VALUES ('usr_gran', '+919000066666', 'Gran Rao', 'parent', NULL, 1, '2026-11-01T00:00:00.000Z')").run();
    ts.handle.sqlite.prepare("UPDATE guardians SET user_id = 'usr_gran' WHERE child_rider_id = 'rdr_aarav' AND is_primary = 0").run();
    const gran = await signInAs(ts.base, "usr_gran");
    expect((await gran("GET", "/api/rider/children")).json.children.map((c: any) => c.name)).toEqual(["Aarav Rao"]);
    expect((await gran("PUT", "/api/rider/children/rdr_aarav/handover-rule", { rule: "code_or_photo" })).status).toBe(403);
    expect((await gran("POST", "/api/rider/children/rdr_aarav/guardians", { name: "Stranger", relation: "Other", phone: "" })).status).toBe(403);
  });

  it("self-drop needs a child of 12 or over and the parent's opt-in, and withdrawing it revokes the opt-in", async () => {
    const rao = await signInAs(ts.base, "usr_parent_rao");
    const young = await rao("PUT", "/api/rider/children/rdr_aarav/handover-rule", { rule: "self_drop", selfDropConsent: true });
    expect(young.status).toBe(422);
    expect(young.json.error.code).toBe("self_drop_too_young");

    const shetty = await signInAs(ts.base, "usr_parent_shetty"); // Vihaan is 12
    expect((await shetty("PUT", "/api/rider/children/rdr_vihaan/handover-rule", { rule: "self_drop" })).json.error.code).toBe("self_drop_needs_consent");
    const on = await shetty("PUT", "/api/rider/children/rdr_vihaan/handover-rule", { rule: "self_drop", selfDropConsent: true });
    expect(on.json).toMatchObject({ handoverRule: "self_drop", selfDropConsented: true });
    expect(count("SELECT COUNT(*) c FROM consents WHERE subject_rider_id = 'rdr_vihaan' AND scope = 'self_drop' AND revoked_at IS NULL")).toBe(1);
    const off = await shetty("PUT", "/api/rider/children/rdr_vihaan/handover-rule", { rule: "code_required" });
    expect(off.json).toMatchObject({ handoverRule: "code_required", selfDropConsented: false });
    expect(count("SELECT COUNT(*) c FROM consents WHERE subject_rider_id = 'rdr_vihaan' AND scope = 'self_drop' AND revoked_at IS NULL")).toBe(0);
  });
});

describe("home drop-off: the one-time code", () => {
  it("sends a code to every authorised guardian with a phone when the vehicle is about 5 minutes away, and not before", async () => {
    const { route, driver, tripId, stop } = await aaravReturn({ arrive: false });
    const family = sql<any>("SELECT rider_id FROM trips WHERE id = ?", tripId)[0].rider_id as string;
    // An unauthorised guardian and one without a phone get nothing.
    const rao = await signInAs(ts.base, "usr_parent_rao");
    if (family === "rdr_aarav" || family === "rdr_anika") {
      await rao("POST", `/api/rider/children/${family}/guardians`, { name: "Uncle Vinod", relation: "Uncle", phone: "98450 99887", authorisedHandover: false });
      await rao("POST", `/api/rider/children/${family}/guardians`, { name: "Meena Devi", relation: "Neighbour", phone: "", authorisedHandover: true });
    }
    const sock = await connectSocket(ts.base, driver.cookie());
    open.push(sock);

    // 6 km away: far more than 5 minutes. Nothing is sent.
    expect((await sock.sendLocation({ lat: stop.lat + 0.055, lng: stop.lng, source: "simulator" })).ok).toBe(true);
    expect(smsFor(tripId)).toEqual([]);
    expect(count("SELECT COUNT(*) c FROM handover_codes")).toBe(0);

    // About 300 m away: within 5 minutes. Codes go out.
    ts.handle.sqlite.prepare("DELETE FROM driver_positions").run();
    expect((await sock.sendLocation({ lat: stop.lat + 0.003, lng: stop.lng, source: "simulator" })).ok).toBe(true);
    const sent = smsFor(tripId);
    expect(sent.map((m) => m.to_phone).sort()).toEqual(["+919000010001", "+919000019001"]); // the two authorised guardians with phones
    for (const m of sent) {
      expect(m.body).toMatch(/Rasta \(Demo\)/);
      expect(m.body).toMatch(/Handover code: \d{4}\./);
      expect(m.body).toContain("expires 30 minutes after arrival");
      expect(m.body).toContain("locks after 3 wrong tries");
    }
    expect(new Set(sent.map((m) => codeOf(m.body))).size).toBe(2); // each guardian has their own code

    // Stored as hashes only, for this trip only; more positions do not send more.
    expect(sql<any>("SELECT code_hash FROM handover_codes").every((c: any) => !/^\d{4}$/.test(c.code_hash) && c.code_hash.includes(":"))).toBe(true);
    await sock.sendLocation({ lat: stop.lat + 0.0028, lng: stop.lng, source: "simulator" });
    expect(smsFor(tripId)).toHaveLength(2);
    expect(count("SELECT COUNT(*) c FROM handover_codes WHERE handover_id = ?", `ho_${tripId}`)).toBe(2);

    // The parent is told codes were sent, but the notification never contains a code.
    const notes = sql<any>("SELECT title, body FROM notifications WHERE user_id = 'usr_parent_rao' AND type = 'handover_codes_sent'");
    expect(notes.length).toBeGreaterThan(0);
    expect(notes[0].body).toContain("Demo SMS");
    for (const m of sent) expect(JSON.stringify(notes)).not.toContain(codeOf(m.body));
    // Not arrived yet: the code cannot be used.
    const early = await verify(driver, route.id, { method: "code", tripId, code: codeOf(sent[0]!.body) });
    expect(early.status).toBe(409);
    expect(early.json.error.code).toBe("not_arrived");
    expect(sql<any>("SELECT result FROM handover_attempts").map((a: any) => a.result)).toEqual(["not_arrived"]);
  });

  it("sends the codes on arrival if the vehicle was never tracked, and starts a 30-minute clock", async () => {
    const { tripId } = await aaravReturn();
    expect(smsFor(tripId).length).toBeGreaterThanOrEqual(2);
    const h = sql<any>("SELECT arrived_at, expires_at, status FROM handovers WHERE trip_id = ?", tripId)[0];
    expect(h.status).toBe("codes_sent");
    expect(Date.parse(h.expires_at) - Date.parse(h.arrived_at)).toBe(30 * 60_000);
  });

  it("is valid for that child and that trip only", async () => {
    const { route, driver, tripId } = await aaravReturn();
    const code = codeFor(tripId, "+919000010001");
    // The sibling at the same house has their own handover: this code does not work for them.
    const v = await view(driver, route.id);
    const otherTrip = (route.tripIds as string[]).find((t) => t !== tripId)!;
    expect(v.stops.some((s: any) => s.riders.some((r: any) => r.tripId === otherTrip))).toBe(true);
    await act(driver, route.id, { action: "drop", tripIds: [tripId] }).then((r) => expect(r.status).toBe(409)); // still unverified
    expect((await verify(driver, route.id, { method: "code", tripId, code })).status).toBe(200);
    expect(sql<any>("SELECT trip_id FROM handovers").map((h: any) => h.trip_id)).toEqual([tripId]);
    // A different trip (not even on this route) cannot be verified with it.
    expect((await verify(driver, route.id, { method: "code", tripId: "trip_sub_kabir_2026-11-30_r", code })).status).toBe(404);
  });
});

describe("verifying the handover", () => {
  it("shows the receiver's name and photo for a valid code, and only then lets the child be dropped", async () => {
    const { route, driver, tripId, firstName } = await aaravReturn();
    // Without a handover the drop is refused by the server, whatever the app sends.
    const refused = await act(driver, route.id, { action: "drop", tripIds: [tripId] });
    expect(refused.status).toBe(409);
    expect(refused.json.error.code).toBe("handover_required");
    expect(state(tripId)).toBe("at_destination");

    const code = codeFor(tripId, "+919000019001"); // the grandmother's code
    const ok = await verify(driver, route.id, { method: "code", tripId, code });
    expect(ok.status).toBe(200);
    expect(ok.json.receiver).toMatchObject({ name: "Kamala Rao", relation: "Grandmother", method: "code" });
    expect(ok.json.receiver.photo).toMatch(/^data:image\//);
    expect(ok.json.replayed).toBe(false);
    expect(JSON.stringify(ok.json)).not.toContain(code);

    // The same entry again changes nothing.
    expect((await verify(driver, route.id, { method: "code", tripId, code })).json.replayed).toBe(true);
    expect(count("SELECT COUNT(*) c FROM handover_attempts WHERE result = 'ok'")).toBe(1);

    const dropped = await act(driver, route.id, { action: "drop", tripIds: [tripId] });
    expect(dropped.status).toBe(200);
    expect(state(tripId)).toBe("completed");
    const ev = sql<any>("SELECT payload FROM trip_events WHERE trip_id = ? AND type = 'dropped'", tripId)[0];
    expect(JSON.parse(ev.payload).handover).toMatchObject({ method: "code" });
    const note = sql<any>("SELECT body FROM notifications WHERE user_id = 'usr_parent_rao' AND title = 'Trip completed' AND trip_id = ?", tripId)[0];
    expect(note.body).toContain(`${firstName} was received by Kamala Rao`);
    // The audit trail records who was verified, not the code.
    expect(count("SELECT COUNT(*) c FROM audit_logs WHERE action = 'handover.verified' AND entity_id = ?", tripId)).toBe(1);
    expect(JSON.stringify(sql("SELECT * FROM audit_logs WHERE entity_id = ?", tripId))).not.toContain(code);
    expect(JSON.stringify(sql("SELECT * FROM handover_attempts"))).not.toContain(code);
  });

  it("WRONG CODE: refuses it, says how many tries are left, logs every attempt, and does not release the child", async () => {
    const { route, driver, tripId } = await aaravReturn();
    const right = codeFor(tripId, "+919000010001");
    const r1 = await verify(driver, route.id, { method: "code", tripId, code: wrongCode(right) });
    expect(r1.status).toBe(422);
    expect(r1.json.error.code).toBe("wrong_code");
    expect(r1.json.error.message).toContain("2 tries left");
    const r2 = await verify(driver, route.id, { method: "code", tripId, code: wrongCode(right) });
    expect(r2.json.error.message).toContain("1 try left");
    // The driver sees the tries going down.
    const v = await view(driver, route.id);
    const h = handoverOf(v, tripId);
    expect(h).toMatchObject({ attemptsLeft: 1, canVerify: true, locked: false });
    expect(h.message).toContain("1 try left");
    expect((await act(driver, route.id, { action: "drop", tripIds: [tripId] })).status).toBe(409);
    expect(state(tripId)).toBe("at_destination");
    // A right code after wrong ones still works (the lock is at three).
    expect((await verify(driver, route.id, { method: "code", tripId, code: right })).status).toBe(200);
    expect(sql<any>("SELECT result FROM handover_attempts ORDER BY rowid").map((a: any) => a.result)).toEqual(["wrong", "wrong", "ok"]);
  });

  it("LOCKED CODE: locks after three wrong attempts, alerts the parent and operations, and refuses even the right code", async () => {
    const { route, driver, tripId, firstName } = await aaravReturn();
    const right = codeFor(tripId, "+919000010001");
    const rao = await socketFor("usr_parent_rao");
    const opsSocket = await socketFor("usr_ops_1");
    const bad = wrongCode(right);
    expect((await verify(driver, route.id, { method: "code", tripId, code: bad })).status).toBe(422);
    expect((await verify(driver, route.id, { method: "code", tripId, code: bad })).status).toBe(422);
    const third = await verify(driver, route.id, { method: "code", tripId, code: bad });
    expect(third.status).toBe(423);
    expect(third.json.error.code).toBe("handover_locked");

    // Even the right code is refused now.
    const after = await verify(driver, route.id, { method: "code", tripId, code: right });
    expect(after.status).toBe(423);
    expect((await act(driver, route.id, { action: "drop", tripIds: [tripId] })).status).toBe(409);
    expect(state(tripId)).toBe("at_destination");
    const h = sql<any>("SELECT status, wrong_attempts, locked_at FROM handovers WHERE trip_id = ?", tripId)[0];
    expect(h).toMatchObject({ status: "locked", wrong_attempts: 3 });
    expect(h.locked_at).toBeTruthy();

    // The parent and operations are alerted, in app and live.
    const parent = sql<any>("SELECT title, body, priority FROM notifications WHERE user_id = 'usr_parent_rao' AND type = 'handover_locked'");
    expect(parent).toHaveLength(1);
    expect(parent[0]).toMatchObject({ title: `Handover locked for ${firstName}`, priority: "high" });
    const opsNote = sql<any>("SELECT title, priority FROM notifications WHERE user_id = 'usr_ops_1' AND type = 'handover_locked'");
    expect(opsNote).toHaveLength(1);
    expect(opsNote[0].priority).toBe("high");
    expect(sql<any>("SELECT kind, status, severity, trip_ids FROM incidents WHERE kind = 'handover'")).toMatchObject([{ status: "open", severity: "high" }]);
    await rao.settle(300);
    expect(rao.events("notification:new").some((n) => n.type === "handover_locked" && n.priority === "high")).toBe(true);
    expect(opsSocket.events("notification:new").some((n) => n.type === "handover_locked")).toBe(true);

    // Every attempt is logged, including the lock and the refused right code.
    expect(sql<any>("SELECT result FROM handover_attempts ORDER BY rowid").map((a: any) => a.result)).toEqual(["wrong", "wrong", "wrong", "locked", "locked"]);
    // The driver's screen says so.
    const driverView = handoverOf(await view(driver, route.id), tripId);
    expect(driverView).toMatchObject({ locked: true, canVerify: false });
    expect(driverView.message).toContain("Do not hand");
  });

  it("operations can reissue codes after checking; old codes never work again, and ops cannot verify anyone itself", async () => {
    const { route, driver, tripId } = await aaravReturn();
    const old = codeFor(tripId, "+919000010001");
    for (let i = 0; i < 3; i++) await verify(driver, route.id, { method: "code", tripId, code: wrongCode(old) });
    expect((await verify(driver, route.id, { method: "code", tripId, code: old })).status).toBe(423);

    expect((await (await signInAs(ts.base, "usr_drv_1"))("POST", `/api/ops/handovers/${tripId}/reissue`, { reason: "Checked by phone" })).status).toBe(403);
    expect((await ops("POST", `/api/ops/handovers/${tripId}/reissue`, { reason: "x" })).status).toBe(400); // a reason is required
    const re = await ops("POST", `/api/ops/handovers/${tripId}/reissue`, { reason: "Spoke to Sunita Rao by phone; she is at the door." });
    expect(re.status).toBe(200);
    expect(re.json.sent).toBe(2);
    expect(count("SELECT COUNT(*) c FROM audit_logs WHERE action = 'handover.reissued' AND entity_id = ?", tripId)).toBe(1);
    expect(sql<any>("SELECT status, wrong_attempts FROM handovers WHERE trip_id = ?", tripId)[0]).toMatchObject({ status: "codes_sent", wrong_attempts: 0 });

    const fresh = smsFor(tripId).slice(-2).map((m) => codeOf(m.body));
    const oldOnes = smsFor(tripId).slice(0, 2).map((m) => codeOf(m.body));
    // An old code is refused (unless it happens to equal a new one).
    const stale = oldOnes.find((c) => !fresh.includes(c))!;
    expect((await verify(driver, route.id, { method: "code", tripId, code: stale })).status).toBe(422);
    expect((await verify(driver, route.id, { method: "code", tripId, code: fresh[0]! })).status).toBe(200);
    // It cannot be reissued after the child has been handed over.
    expect((await ops("POST", `/api/ops/handovers/${tripId}/reissue`, { reason: "again again" })).json.error.code).toBe("already_verified");
  });

  it("EXPIRED CODE: a code stops working 30 minutes after arrival, the attempt is logged, and the child is not released", async () => {
    const { route, driver, tripId } = await aaravReturn();
    const code = codeFor(tripId, "+919000010001");
    // 31 minutes after the vehicle arrived.
    ts.handle.sqlite.prepare("UPDATE handovers SET arrived_at = ?, expires_at = ? WHERE trip_id = ?").run(new Date(Date.now() - 31 * 60_000).toISOString(), new Date(Date.now() - 60_000).toISOString(), tripId);
    const r = await verify(driver, route.id, { method: "code", tripId, code });
    expect(r.status).toBe(410);
    expect(r.json.error.code).toBe("handover_expired");
    expect(sql<any>("SELECT result FROM handover_attempts").map((a: any) => a.result)).toEqual(["expired"]);
    expect(sql<any>("SELECT wrong_attempts FROM handovers WHERE trip_id = ?", tripId)[0].wrong_attempts).toBe(0); // expiry is not a wrong guess
    expect((await act(driver, route.id, { action: "drop", tripIds: [tripId] })).status).toBe(409);
    expect(state(tripId)).toBe("at_destination");
    const hv = handoverOf(await view(driver, route.id), tripId);
    expect(hv).toMatchObject({ expired: true, canVerify: false });

    // Operations reissues; the new codes run for another 30 minutes.
    expect((await ops("POST", `/api/ops/handovers/${tripId}/reissue`, { reason: "Parent confirmed at the door" })).status).toBe(200);
    const exp = sql<any>("SELECT expires_at FROM handovers WHERE trip_id = ?", tripId)[0].expires_at;
    expect(Date.parse(exp) - Date.now()).toBeGreaterThan(29 * 60_000);
    expect((await verify(driver, route.id, { method: "code", tripId, code: codeOf(smsFor(tripId).at(-1)!.body) })).status).toBe(200);
  });

  it("is for the route's own driver only, and needs a driver sign-in", async () => {
    const { route, tripId } = await aaravReturn();
    const code = codeFor(tripId, "+919000010001");
    const body = { method: "code", tripId, code };
    expect((await verify(await signInAs(ts.base, "usr_drv_2"), route.id, body)).status).toBe(404);
    expect((await verify(await signInAs(ts.base, "usr_parent_rao"), route.id, body)).status).toBe(403);
    expect((await verify(ops, route.id, body)).status).toBe(403);
    expect((await verify(makeClient(ts.base), route.id, body)).status).toBe(401);
    const d1 = await signInAs(ts.base, "usr_drv_1");
    expect((await verify(d1, route.id, { method: "code", tripId, code: "12" })).status).toBe(400);
    expect((await verify(d1, route.id, { method: "code", tripId, code: "12ab" })).status).toBe(400);
    expect(count("SELECT COUNT(*) c FROM handover_attempts")).toBe(0); // refused before it counts as an attempt
  });

  it("does not apply to the morning ride to school", async () => {
    const run = await plan();
    const route = routeOf(run, "Aarav Rao", "outbound");
    const d1 = await signInAs(ts.base, "usr_drv_1");
    const r = await verify(d1, route.id, { method: "code", tripId: route.tripIds[0], code: "1234" });
    expect(r.status).toBe(409);
    expect(r.json.error.code).toBe("handover_not_required");
  });
});

describe("photo check, PIN cards and self-drop", () => {
  it("allows a photo check only when the child's rule is 'code or photo', and only for an authorised guardian", async () => {
    // Vihaan Shetty's rule is code or photo.
    const run = await plan();
    const route = routeOf(run, "Vihaan Shetty", "return");
    const driver = await signInAs(ts.base, sql<any>("SELECT u.id FROM route_plans rp JOIN drivers d ON d.id = rp.driver_id JOIN users u ON u.id = d.user_id WHERE rp.id = ?", route.id)[0].id as string);
    // A guardian who is not authorised.
    const shetty = await signInAs(ts.base, "usr_parent_shetty");
    const added = await shetty("POST", "/api/rider/children/rdr_vihaan/guardians", { name: "Uncle Vinod", relation: "Uncle", phone: "", authorisedHandover: false });
    const uncle = added.json.guardians.find((g: any) => g.name === "Uncle Vinod");
    const { tripId, firstName } = await toFirstHome(route, driver);
    if (firstName !== "Vihaan") {
      // The sibling comes first: finish them with their code, then continue to Vihaan.
      expect((await verify(driver, route.id, { method: "code", tripId, code: codeFor(tripId, "+919000010002") })).status).toBe(200);
      await act(driver, route.id, { action: "drop", tripIds: [tripId] });
      const v = await view(driver, route.id);
      await act(driver, route.id, { action: "arrive", tripIds: v.next.primary.tripIds });
    }
    const vihaan = sql<any>("SELECT id FROM trips WHERE rider_id = 'rdr_vihaan' AND direction = 'return' AND service_date = '2026-11-30'")[0].id as string;
    const v = await view(driver, route.id);
    const h = handoverOf(v, vihaan);
    expect(h.rule).toBe("code_or_photo");
    expect(h.photoCandidates.map((p: any) => p.name).sort()).toEqual(["Deepa Shetty", "Ramesh Shetty"]); // authorised guardians only
    expect(h.photoCandidates.every((p: any) => p.photo?.startsWith("data:image/"))).toBe(true);

    expect((await verify(driver, route.id, { method: "photo", tripId: vihaan, guardianId: uncle.id })).json.error.code).toBe("not_authorised");
    const ok = await verify(driver, route.id, { method: "photo", tripId: vihaan, guardianId: h.photoCandidates[0].guardianId });
    expect(ok.status).toBe(200);
    expect(ok.json.receiver.method).toBe("photo");
    expect(sql<any>("SELECT method, result FROM handover_attempts WHERE trip_id = ?", vihaan)).toEqual([{ method: "photo", result: "ok" }]);
    expect((await act(driver, route.id, { action: "drop", tripIds: [vihaan] })).status).toBe(200);
  }, 30_000);

  it("refuses a photo check when the rule needs a code, and a locked handover refuses photo checks too", async () => {
    const { route, driver, tripId } = await aaravReturn();
    const gid = sql<any>("SELECT id FROM guardians WHERE child_rider_id = (SELECT rider_id FROM trips WHERE id = ?) AND is_primary = 1", tripId)[0].id as string;
    const r = await verify(driver, route.id, { method: "photo", tripId, guardianId: gid });
    expect(r.status).toBe(403);
    expect(r.json.error.code).toBe("photo_not_allowed");
    expect(state(tripId)).toBe("at_destination");
    expect(count("SELECT COUNT(*) c FROM handovers WHERE status = 'verified'")).toBe(0);
  });

  it("a guardian with no phone uses a fixed PIN from a receiver card, which only works for their own child", async () => {
    // Myra Iyer's grandmother has no phone and a seeded PIN. Kabir Menon rides the same van.
    const run = await plan();
    const route = routeOf(run, "Myra Iyer", "return");
    const driverUser = sql<any>("SELECT u.id FROM route_plans rp JOIN drivers d ON d.id = rp.driver_id JOIN users u ON u.id = d.user_id WHERE rp.id = ?", route.id)[0].id as string;
    const driver = await signInAs(ts.base, driverUser);
    expect(sql<any>("SELECT phone, pin_hash FROM guardians WHERE name = 'Parvathi Iyer'")[0]).toMatchObject({ phone: "" });
    expect(sql<any>("SELECT pin_hash FROM guardians WHERE name = 'Parvathi Iyer'")[0].pin_hash).not.toContain("2468");

    // Drive the van, handling each child by their own rule.
    expect((await act(driver, route.id, { action: "start" })).status).toBe(200);
    const results: Record<string, string> = {};
    for (let i = 0; i < 30; i++) {
      const v = await view(driver, route.id);
      if (v.completed || !v.next?.primary) break;
      const p = v.next.primary;
      const stop = v.stops[v.next.stopSeq];
      if (p.action === "drop") {
        for (const r of stop.riders.filter((x: any) => p.tripIds.includes(x.tripId))) {
          const hv = r.handover;
          if (hv.selfDrop) results[r.firstName] = "self_drop";
          else if (r.firstName === "Myra") {
            // Kabir's PIN-less child: the PIN 2468 belongs to Myra's grandmother only.
            const ok = await verify(driver, route.id, { method: "code", tripId: r.tripId, code: "2468" });
            expect(ok.status).toBe(200);
            expect(ok.json.receiver).toMatchObject({ name: "Parvathi Iyer", relation: "Grandmother", method: "pin" });
            results[r.firstName] = "pin";
          } else {
            const wrong = await verify(driver, route.id, { method: "code", tripId: r.tripId, code: "2468" });
            expect(wrong.status).toBe(422); // another child's PIN is just a wrong code
            expect((await verify(driver, route.id, { method: "code", tripId: r.tripId, code: codeFor(r.tripId) })).status).toBe(200);
            results[r.firstName] = "code";
          }
        }
      }
      const done = await act(driver, route.id, { action: p.action, tripIds: p.tripIds });
      expect(done.status, JSON.stringify(done.json)).toBe(200);
    }
    expect(results).toEqual({ Reyansh: "self_drop", Myra: "pin", Kabir: "code" });
    expect(sql<any>("SELECT status FROM route_plans WHERE id = ?", route.id)[0].status).toBe("completed");
  }, 30_000);

  it("SELF-DROP: a child whose parent opted in can be dropped without a code, and the family is told so", async () => {
    const run = await plan();
    const route = routeOf(run, "Reyansh Pillai", "return");
    const driverUser = sql<any>("SELECT u.id FROM route_plans rp JOIN drivers d ON d.id = rp.driver_id JOIN users u ON u.id = d.user_id WHERE rp.id = ?", route.id)[0].id as string;
    const driver = await signInAs(ts.base, driverUser);
    await act(driver, route.id, { action: "start" });
    const reyansh = sql<any>("SELECT id FROM trips WHERE rider_id = 'rdr_reyansh' AND direction = 'return' AND service_date = '2026-11-30'")[0].id as string;
    // Drive until Reyansh is at his stop.
    for (let i = 0; i < 30; i++) {
      const v = await view(driver, route.id);
      const p = v.next.primary;
      const here = v.stops[v.next.stopSeq].riders.find((r: any) => r.tripId === reyansh);
      if (p.action === "drop" && here) break;
      // Other children need their codes before they can be dropped.
      if (p.action === "drop") for (const r of v.stops[v.next.stopSeq].riders.filter((x: any) => p.tripIds.includes(x.tripId) && x.handover.required)) await verify(driver, route.id, { method: "code", tripId: r.tripId, code: r.firstName === "Myra" ? "2468" : codeFor(r.tripId) });
      expect((await act(driver, route.id, { action: p.action, tripIds: p.tripIds })).status).toBe(200);
    }
    const v = await view(driver, route.id);
    const hv = handoverOf(v, reyansh);
    expect(hv).toMatchObject({ required: false, selfDrop: true, rule: "self_drop" });
    expect(hv.message).toContain("self-drop");
    // Verifying makes no sense for him.
    expect((await verify(driver, route.id, { method: "code", tripId: reyansh, code: "1234" })).json.error.code).toBe("handover_not_required");
    // No codes were sent for him.
    expect(smsFor(reyansh)).toEqual([]);
    const dropped = await act(driver, route.id, { action: "drop", tripIds: [reyansh] });
    expect(dropped.status).toBe(200);
    expect(state(reyansh)).toBe("completed");
    expect(JSON.parse(sql<any>("SELECT payload FROM trip_events WHERE trip_id = ? AND type = 'dropped'", reyansh)[0].payload).handover).toMatchObject({ method: "self_drop" });
    expect(sql<any>("SELECT body FROM notifications WHERE trip_id = ? AND title = 'Trip completed' AND user_id = 'usr_parent_pillai'", reyansh)[0].body).toContain("self-drop rule you chose");
  }, 30_000);

  it("self-drop only counts while it is allowed: without the opt-in it is treated as a code-required child", async () => {
    // A rule of self_drop in the database is not enough on its own: the parent's opt-in has to be on record.
    ts.handle.sqlite.prepare("UPDATE consents SET revoked_at = '2026-11-20T00:00:00.000Z' WHERE subject_rider_id = 'rdr_reyansh' AND scope = 'self_drop'").run();
    ts.handle.sqlite.prepare("UPDATE children SET handover_rule = 'self_drop' WHERE rider_id = 'rdr_aarav'").run(); // and Aarav is only 10
    const run = await plan();
    const route = routeOf(run, "Aarav Rao", "return");
    const driver = await signInAs(ts.base, "usr_drv_1");
    const { tripId } = await toFirstHome(route, driver);
    const hv = handoverOf(await view(driver, route.id), tripId);
    expect(hv).toMatchObject({ required: true, selfDrop: false });
    expect((await act(driver, route.id, { action: "drop", tripIds: [tripId] })).json.error.code).toBe("handover_required");
    expect(smsFor(tripId).length).toBeGreaterThan(0); // codes were sent, as for any child who needs one
  });

  it("creates a fixed PIN for a receiver card, shows it once, stores only a hash, and a reset retires the old one", async () => {
    const rao = await signInAs(ts.base, "usr_parent_rao");
    const g = (await rao("GET", "/api/rider/children")).json.children.find((c: any) => c.riderId === "rdr_aarav").guardians.find((x: any) => x.name === "Kamala Rao");
    expect(g.hasPin).toBe(false);
    const first = await rao("POST", `/api/rider/children/rdr_aarav/guardians/${g.id}/pin`);
    expect(first.status).toBe(200);
    expect(first.json.pin).toMatch(/^\d{4}$/);
    expect(sql<any>("SELECT pin_hash FROM guardians WHERE id = ?", g.id)[0].pin_hash).not.toContain(first.json.pin);
    expect((await rao("GET", "/api/rider/children")).json.children[0].guardians.find((x: any) => x.id === g.id)).toMatchObject({ hasPin: true });
    expect(JSON.stringify((await rao("GET", "/api/rider/children")).json)).not.toContain(first.json.pin);

    const card = await rao("GET", `/api/rider/children/rdr_aarav/guardians/${g.id}/card`);
    expect(card.json).toMatchObject({ name: "Kamala Rao", relation: "Grandmother", childName: "Aarav Rao", hasPin: true, authorised: true });
    expect(card.json.photo).toMatch(/^data:image\//);
    expect(JSON.stringify(card.json)).not.toContain(first.json.pin); // the PIN is not retrievable later

    const second = await rao("POST", `/api/rider/children/rdr_aarav/guardians/${g.id}/pin`);
    // The card works at the door until it is reset, and not after.
    const { route, driver, tripId } = await aaravReturn();
    const rider = sql<any>("SELECT rider_id FROM trips WHERE id = ?", tripId)[0].rider_id as string;
    if (rider === "rdr_aarav") {
      if (first.json.pin !== second.json.pin) expect((await verify(driver, route.id, { method: "code", tripId, code: first.json.pin })).status).toBe(422);
      const ok = await verify(driver, route.id, { method: "code", tripId, code: second.json.pin });
      expect(ok.json.receiver).toMatchObject({ name: "Kamala Rao", method: "pin" });
    }
    // Only authorised guardians get cards, and only the managing parent can make one.
    expect((await (await signInAs(ts.base, "usr_parent_iyer"))("POST", `/api/rider/children/rdr_aarav/guardians/${g.id}/pin`)).status).toBe(404);
  });
});

describe("nobody home: wait 5 minutes, call the guardians in order, then alert operations", () => {
  it("never releases the child: waits, creates call tasks in priority order, and alerts ops when nobody is reached", async () => {
    const { route, driver, tripId, firstName } = await aaravReturn();
    const riderId = sql<any>("SELECT rider_id FROM trips WHERE id = ?", tripId)[0].rider_id as string;
    // Put the grandmother first in the call order, and add a guardian without a phone (cannot be called).
    const rao = await signInAs(ts.base, "usr_parent_rao");
    const gs = (await rao("GET", "/api/rider/children")).json.children.find((c: any) => c.riderId === riderId).guardians;
    await rao("POST", `/api/rider/children/${riderId}/guardians`, { name: "Meena Devi", relation: "Neighbour", phone: "", authorisedHandover: true });
    const all = (await rao("GET", "/api/rider/children")).json.children.find((c: any) => c.riderId === riderId).guardians;
    await rao("POST", `/api/rider/children/${riderId}/guardians/reorder`, { order: [gs[1].id, all.find((g: any) => g.name === "Meena Devi").id, gs[0].id] });

    // Nobody came to the door.
    const w = await ho(driver, route.id, "waiting", { tripId });
    expect(w.status).toBe(200);
    expect(w.json.status).toBe("waiting");
    expect(w.json.wait).toMatchObject({ ready: false });
    expect(w.json.tasks).toEqual([]);
    const readyAt = Date.parse(w.json.wait.readyAt) - Date.parse(w.json.wait.startedAt);
    expect(readyAt).toBe(5 * 60_000);
    expect(sql<any>("SELECT title, priority FROM notifications WHERE user_id = 'usr_parent_rao' AND type = 'handover_waiting'")).toMatchObject([{ priority: "high" }]);
    // Repeating it does not restart the clock.
    const started = sql<any>("SELECT wait_started_at FROM handovers WHERE trip_id = ?", tripId)[0].wait_started_at;
    await ho(driver, route.id, "waiting", { tripId });
    expect(sql<any>("SELECT wait_started_at FROM handovers WHERE trip_id = ?", tripId)[0].wait_started_at).toBe(started);

    // Too early: the server will not create the tasks.
    const early = await ho(driver, route.id, "call-tasks", { tripId });
    expect(early.status).toBe(409);
    expect(early.json.error.code).toBe("wait_not_over");
    expect(sql<any>("SELECT COUNT(*) c FROM handover_tasks")[0].c).toBe(0);
    expect((await act(driver, route.id, { action: "drop", tripIds: [tripId] })).status).toBe(409);

    // Five minutes have passed.
    ts.handle.sqlite.prepare("UPDATE handovers SET wait_started_at = ? WHERE trip_id = ?").run(new Date(Date.now() - 6 * 60_000).toISOString(), tripId);
    const tasks = await ho(driver, route.id, "call-tasks", { tripId });
    expect(tasks.status).toBe(200);
    expect(tasks.json.status).toBe("calling");
    // Priority order, only guardians who can be called. The neighbour has no phone.
    expect(tasks.json.tasks.map((t: any) => [t.seq, t.name, t.status])).toEqual([[1, "Kamala Rao", "pending"], [2, "Sunita Rao", "pending"]]);
    expect(tasks.json.tasks[0].phone).toBe("+919000019001");
    expect(sql<any>("SELECT type FROM notifications WHERE user_id = 'usr_parent_rao' AND type = 'handover_calling'")).toHaveLength(1);
    // Repeating it does not create the tasks twice.
    expect((await ho(driver, route.id, "call-tasks", { tripId })).json.tasks).toHaveLength(2);

    // The first guardian does not answer: nothing escalates yet. The second does not either: operations is alerted.
    expect((await ho(driver, route.id, `tasks/${tasks.json.tasks[0].id}`, { tripId, result: "no_answer" })).json.status).toBe("calling");
    expect(count("SELECT COUNT(*) c FROM notifications WHERE user_id = 'usr_ops_1' AND type = 'handover_escalated'")).toBe(0);
    const last = await ho(driver, route.id, `tasks/${tasks.json.tasks[1].id}`, { tripId, result: "no_answer" });
    expect(last.json.status).toBe("escalated");
    const alert = sql<any>("SELECT title, body, priority FROM notifications WHERE user_id = 'usr_ops_1' AND type = 'handover_escalated'");
    expect(alert).toHaveLength(1);
    expect(alert[0].priority).toBe("high");
    expect(alert[0].body).toContain("NOT been released");
    expect(sql<any>("SELECT kind, status FROM incidents WHERE kind = 'handover'")).toMatchObject([{ status: "open" }]);
    expect(sql<any>("SELECT type FROM notifications WHERE user_id = 'usr_parent_rao' AND type = 'handover_escalated'")).toHaveLength(1);

    // Throughout, the child is not released: no drop, no completion.
    expect((await act(driver, route.id, { action: "drop", tripIds: [tripId] })).json.error.code).toBe("handover_required");
    expect(state(tripId)).toBe("at_destination");
    expect(last.json.message).toContain("Do not hand");
    expect(firstName).toBeTruthy();
    // The incident shows in the live ops console with the child as an affected rider.
    const live = (await ops("GET", "/api/ops/live")).json;
    const inc = live.incidents.find((i: any) => i.kind === "handover");
    expect(inc).toMatchObject({ status: "open", severity: "high", kindLabel: "Handover not completed" });
    expect(inc.affected[0].tripId).toBe(tripId);
    expect(inc.nextAction).toBeTruthy();
    // Even now, a guardian who arrives with a valid code is the only way out.
    expect((await verify(driver, route.id, { method: "code", tripId, code: codeFor(tripId, "+919000010001") })).status).toBe(200);
    expect((await act(driver, route.id, { action: "drop", tripIds: [tripId] })).status).toBe(200);
  });

  it("a guardian who is reached keeps the handover open, and the driver can alert operations at any time after waiting", async () => {
    const { route, driver, tripId } = await aaravReturn();
    await ho(driver, route.id, "waiting", { tripId });
    ts.handle.sqlite.prepare("UPDATE handovers SET wait_started_at = ? WHERE trip_id = ?").run(new Date(Date.now() - 6 * 60_000).toISOString(), tripId);
    const tasks = (await ho(driver, route.id, "call-tasks", { tripId })).json.tasks;
    await ho(driver, route.id, `tasks/${tasks[0].id}`, { tripId, result: "reached" });
    const v = (await ho(driver, route.id, `tasks/${tasks[1].id}`, { tripId, result: "no_answer" })).json;
    expect(v.status).toBe("calling"); // someone is coming: no escalation
    expect(count("SELECT COUNT(*) c FROM notifications WHERE user_id = 'usr_ops_1' AND type = 'handover_escalated'")).toBe(0);
    expect((await ho(driver, route.id, `tasks/${tasks[0].id}`, { tripId, result: "no_answer" })).json.tasks[0].status).toBe("reached"); // a finished task stays as it was
    expect((await ho(driver, route.id, "alert-ops", { tripId })).json.status).toBe("escalated");
    expect(count("SELECT COUNT(*) c FROM notifications WHERE user_id = 'usr_ops_1' AND type = 'handover_escalated'")).toBe(1);
    expect((await ho(driver, route.id, "alert-ops", { tripId })).json.status).toBe("escalated"); // repeating alerts nobody twice
    expect(count("SELECT COUNT(*) c FROM notifications WHERE user_id = 'usr_ops_1' AND type = 'handover_escalated'")).toBe(1);
  });

  it("works without anyone pressing a button: the sweep creates the tasks after 5 minutes and alerts ops 10 minutes later", async () => {
    const { route, driver, tripId } = await aaravReturn();
    await ho(driver, route.id, "waiting", { tripId });
    const started = Date.parse(sql<any>("SELECT wait_started_at FROM handovers WHERE trip_id = ?", tripId)[0].wait_started_at);
    ts.live.sweep(started + 4 * 60_000);
    expect(sql<any>("SELECT status FROM handovers WHERE trip_id = ?", tripId)[0].status).toBe("waiting");
    ts.live.sweep(started + 5 * 60_000 + 1000);
    expect(sql<any>("SELECT status FROM handovers WHERE trip_id = ?", tripId)[0].status).toBe("calling");
    expect(count("SELECT COUNT(*) c FROM handover_tasks")).toBe(2);
    ts.live.sweep(started + 12 * 60_000);
    expect(sql<any>("SELECT status FROM handovers WHERE trip_id = ?", tripId)[0].status).toBe("calling"); // not yet 10 minutes after the tasks
    ts.live.sweep(started + 5 * 60_000 + 11 * 60_000);
    expect(sql<any>("SELECT status FROM handovers WHERE trip_id = ?", tripId)[0].status).toBe("escalated");
    expect(count("SELECT COUNT(*) c FROM notifications WHERE user_id = 'usr_ops_1' AND type = 'handover_escalated'")).toBe(1);
    expect(state(tripId)).toBe("at_destination");
  });

  it("is refused before arrival, for a handover already verified, and for another driver", async () => {
    const { route, driver, tripId } = await aaravReturn();
    expect((await ho(await signInAs(ts.base, "usr_drv_2"), route.id, "waiting", { tripId })).status).toBe(404);
    expect((await ho(driver, route.id, "call-tasks", { tripId })).json.error.code).toBe("wait_not_started");
    await verify(driver, route.id, { method: "code", tripId, code: codeFor(tripId, "+919000010001") });
    expect((await ho(driver, route.id, "waiting", { tripId })).json.error.code).toBe("already_verified");
    expect((await ho(await signInAs(ts.base, "usr_parent_rao"), route.id, "waiting", { tripId })).status).toBe(403);
  });
});

describe("the Demo SMS panel", () => {
  it("lists the simulated messages, labelled as Demo, for anyone with the link, and can filter by phone", async () => {
    const { tripId } = await aaravReturn();
    const all = await makeClient(ts.base)("GET", "/api/demo/sms");
    expect(all.status).toBe(200);
    expect(all.json.demo).toBe(true);
    expect(all.json.messages.length).toBe(smsFor(tripId).length);
    expect(all.json.messages[0].body).toContain("Rasta (Demo)");
    const one = (await makeClient(ts.base)("GET", "/api/demo/sms?phone=%2B919000019001")).json.messages;
    expect(one.length).toBeGreaterThan(0);
    expect(one.every((m: any) => m.to === "+919000019001" && m.toName === "Kamala Rao")).toBe(true);
  });

  it("does not exist outside demo mode", async () => {
    await aaravReturn();
    config.demoMode = false;
    try {
      expect((await makeClient(ts.base)("GET", "/api/demo/sms")).status).toBe(404);
    } finally {
      config.demoMode = true;
    }
  });
});
