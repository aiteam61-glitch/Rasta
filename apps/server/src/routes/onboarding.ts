import { Router, type Response } from "express";
import { z } from "zod";
import { PRICING_CONFIG, SERVICE_AREA, draftSaveSchema, locateSchema, startSchema, waitlistSchema } from "@rasta/shared";
import { requireRole } from "../auth/middleware.js";
import { todayIst } from "../clock.js";
import { config } from "../config.js";
import type { DbHandle } from "../db/client.js";
import { addDays } from "@rasta/shared";
import { generateTrips, GENERATION_WINDOW_DAYS } from "../services/trip-generator.js";
import { calendarEntries } from "../db/schema.js";
import { eq } from "drizzle-orm";
import { HttpError, parseBody, sendError } from "../http.js";
import { BRIGHTWAVE_JOIN_CODE } from "../db/seed/data.js";
import { confirmOnboarding, discardDraft, getDraft, hasSubscription, joinWaitlist, quoteFromDraft, saveStep, startDraft } from "../services/onboarding.js";
import { getOrganisation, locate, searchOrganisations, searchPlaces } from "../services/places.js";

/** Runs a service call and maps HttpError to the JSON error shape. */
function handle(res: Response, fn: () => unknown) {
  try {
    res.json(fn());
  } catch (e) {
    if (e instanceof HttpError) return void sendError(res, e.status, e.code, e.message, e.details);
    throw e;
  }
}

const orgQuery = z.object({ type: z.enum(["school", "company"]), q: z.string().max(80).default("") });

export function onboardingRouter({ db, sqlite }: DbHandle) {
  const router = Router();
  router.use(requireRole("parent", "adult"));

  router.get("/state", (req, res) => {
    const user = req.auth!.user;
    res.json({
      draft: getDraft(db, user.id),
      hasSubscription: hasSubscription(db, user),
      today: todayIst(),
      serviceArea: SERVICE_AREA,
      pricing: { taxPercent: PRICING_CONFIG.taxPercent, taxLabel: PRICING_CONFIG.taxLabel, pickupWindowMinutes: PRICING_CONFIG.pickupWindowMinutes, skipCutoffHours: PRICING_CONFIG.skipCutoffHours },
      demo: config.demoMode ? { hrCode: BRIGHTWAVE_JOIN_CODE } : null,
    });
  });

  router.post("/start", (req, res) => {
    const body = parseBody(startSchema, req.body, res);
    if (body) handle(res, () => ({ draft: startDraft(db, req.auth!.user, body.path) }));
  });

  router.put("/draft", (req, res) => {
    const body = parseBody(draftSaveSchema, req.body, res);
    if (body) handle(res, () => ({ draft: saveStep(db, req.auth!.user, body) }));
  });

  router.delete("/draft", (req, res) => handle(res, () => (discardDraft(db, req.auth!.user.id), { ok: true })));

  router.get("/places", (req, res) => {
    res.json({ places: searchPlaces(db, String(req.query.q ?? "").slice(0, 80)) });
  });

  router.post("/locate", (req, res) => {
    const body = parseBody(locateSchema, req.body, res);
    if (body) res.json(locate(db, body.lat, body.lng));
  });

  router.get("/organisations", (req, res) => {
    const q = orgQuery.safeParse(req.query);
    if (!q.success) return void sendError(res, 400, "validation_failed", "Choose a type and a short search.");
    res.json({ organisations: searchOrganisations(db, q.data.type, q.data.q) });
  });

  /** Public calendar facts (holiday names, exam and half days) so the schedule preview can explain missing days. */
  router.get("/organisations/:id/calendar", (req, res) => {
    const org = getOrganisation(db, String(req.params.id));
    if (!org) return void sendError(res, 404, "not_found", "Unknown organisation.");
    const entries = db.select().from(calendarEntries).where(eq(calendarEntries.organisationId, org.id)).all();
    res.json({ organisation: org, entries: entries.map((e) => ({ date: e.date, type: e.type, note: e.note, dismissalTime: e.dismissalTime })) });
  });

  router.get("/quote", (req, res) => handle(res, () => quoteFromDraft(db, req.auth!.user)));
  router.post("/confirm", (req, res) =>
    handle(res, () => {
      const result = confirmOnboarding(db, req.auth!.user, req.body);
      // Create the first trips now, so the rider sees them on Today without waiting for the nightly run.
      try {
        generateTrips({ db, sqlite }, { from: addDays(todayIst(), 1), days: GENERATION_WINDOW_DAYS, subscriptionIds: [result.subscriptionId], actorUserId: null });
      } catch (e) {
        console.error("[onboarding] first trip generation failed; the nightly job will create them", e);
      }
      return result;
    }),
  );

  router.post("/waitlist", (req, res) => {
    const body = parseBody(waitlistSchema, req.body, res);
    if (body) handle(res, () => joinWaitlist(db, req.auth!.user, body));
  });

  return router;
}
