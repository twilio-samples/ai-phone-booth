/**
 * Demo-only routes, registered from server.ts by scripts/demo/run.sh (which
 * patches the one line that does it). Never part of the real app.
 *
 * - Plays a scripted call whenever the app places one. Which script depends on
 *   the scenario (DEMO_SCENARIO, or POST /demo/scenario at runtime); see
 *   SCENARIOS below. Status changes and tool calls go through the app's own
 *   /api/callStatus and /api/beans/* routes, so the real handlers run. Only the
 *   transcript is written to Sync directly, as agent.ts does.
 * - Posts a fake Conversation Intelligence result to /intelligence-results
 *   DEMO_SUMMARY_DELAY_MS after a /summary page loads.
 * - Stands in for Mixologist (events.json): the authenticated read API
 *   (GET /api/event, GET /api/event/{slug}, with the real one's auth and query
 *   rules) and the order backend (orders are printed here). POST
 *   /demo/mixologist/control makes it fail or edits an event, to test refresh.
 * - Serves Sync map items and live updates to the browser Sync stand-in
 *   (scripts/demo/stubs/twilio-sync.js).
 * - Adds a "DEMO" badge to every HTML page the app serves.
 * - GET /demo/calls lists the calls the app placed (including their TwiML URL).
 * - POST /demo/reset forgets all calls, so tests start from a clean slate.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { ServerResponse } from "node:http";
import { demo } from "twilio";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { menuNames } from "../../../agent.ts";
import { resolvedConfig } from "../../../config.ts";
import { mixologistAuthHeader, type MixologistEvent } from "../../../mixologist.ts";
import { resetSampleOrders } from "../../../sampleOrders.ts";
import { getSyncItem, readRetryEntry, updateCallTracker, type CallTrackerItem } from "../../../sync.ts";

const STEP_MS = Number(process.env.DEMO_STEP_MS ?? 2000);
const SUMMARY_DELAY_MS = Number(process.env.DEMO_SUMMARY_DELAY_MS ?? 10_000);

export const SCENARIOS = {
  happy: "The caller asks two questions, orders, and hangs up. The summary arrives after the delay.",
  busy: "The line is always busy (SIP 486): two retries, then the start page shows an error.",
  flaky: "The first attempt isn't answered; the automatic retry connects and plays the happy call.",
  hangup: "The caller asks one question and hangs up without ordering.",
  "no-summary": "Same call as happy, but the summary result never arrives.",
} as const;
type Scenario = keyof typeof SCENARIOS;

function parseScenario(value: string | undefined): Scenario {
  if (!value) return "happy";
  if (value in SCENARIOS) return value as Scenario;
  throw new Error(`[demo] Unknown DEMO_SCENARIO "${value}". Use one of: ${Object.keys(SCENARIOS).join(", ")}`);
}

const DEFAULT_SCENARIO = parseScenario(process.env.DEMO_SCENARIO);

type DemoCall = { sid: string; to: string };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function registerDemo(app: FastifyInstance): Promise<void> {
  let scenario: Scenario = DEFAULT_SCENARIO;
  // Bumped by /demo/reset; scripted calls that started earlier stop at their next step.
  let epoch = 0;
  const hungUp = new Set<string>();
  const outcomes = new Map<string, { item: string; ordered: boolean }>();
  const summaryScheduled = new Set<string>();

  // ── Scripted call ─────────────────────────────────────────────────────────
  async function runCall(call: DemoCall): Promise<void> {
    const startEpoch = epoch;
    const scenarioAtStart = scenario;
    const stopped = () => epoch !== startEpoch || hungUp.has(call.sid);
    // Lets /demo/reset and an /admin "terminate active calls" stop the script mid-call.
    const step = async () => {
      await sleep(STEP_MS);
      if (stopped()) throw new Error("hung up");
    };

    // The app writes the retry entry right after placing the call; it maps a
    // retry attempt back to the original call's tracker item.
    let entry = await readRetryEntry(call.sid);
    for (let i = 0; !entry && i < 20; i++) {
      await sleep(100);
      entry = await readRetryEntry(call.sid);
    }
    const trackerSid = entry?.originalCallSid ?? call.sid;
    const attempt = entry?.retryCount ?? 0;

    const callStatus = (CallStatus: string, extra: Record<string, string> = {}) =>
      app.inject({ method: "POST", url: "/api/callStatus", payload: { CallSid: call.sid, CallStatus, ...extra } });
    const tool = (path: string, payload: object = {}) =>
      app.inject({ method: "POST", url: `/api/beans/${path}`, headers: { "x-call-sid": trackerSid }, payload });
    const say = async (role: "user" | "ai", text: string) => {
      const current = (await getSyncItem(trackerSid).fetch()).data as CallTrackerItem;
      await updateCallTracker(trackerSid, { history: [...current.history, { role, text }] });
    };

    await callStatus("ringing");
    await step();
    if (scenarioAtStart === "busy") {
      await callStatus("busy", { SipResponseCode: "486" });
      return;
    }
    if (scenarioAtStart === "flaky" && attempt === 0) {
      await callStatus("no-answer");
      return;
    }
    const startedAt = Date.now();
    await callStatus("in-progress");

    const item = menuNames[0] ?? "house special";
    // An event with options: the caller picks the first one.
    const modifier = resolvedConfig.modifiers[0];
    outcomes.set(trackerSid, { item, ordered: false });

    await step();
    await say("user", `Hi Olivia! What's in the ${item}?`);
    await updateCallTracker(trackerSid, {
      observations: [`Curious about the ${item}`],
      summaries: ["First visit to the booth"],
    });
    await step();
    await say("ai", `The ${item} is one of our most popular picks, and it's made fresh right here.`);
    await tool("drinkQuestions");

    if (scenarioAtStart === "hangup") {
      await step();
      await say("user", "Oh, I have to run. Thanks, bye!");
    } else {
      await step();
      await say("user", "And what does Twilio actually do?");
      await step();
      await say("ai", "Twilio gives developers APIs for voice, messaging and email, so apps can talk to their customers.");
      await tool("twilioQuestion");

      await step();
      await say("user", `Great, I'll have the ${item}${modifier ? ` with ${modifier}` : ""}, please.`);
      const res = await tool("order", { item, modifiers: modifier ? [modifier] : [] });
      const { orderNumber } = res.json() as { orderNumber: string | number };
      outcomes.set(trackerSid, { item, ordered: true });
      await step();
      await say("ai", `Lovely, your ${item} is order number ${orderNumber}. Enjoy, and goodbye!`);
    }

    await step();
    const duration = Math.max(1, Math.round((Date.now() - startedAt) / 1000));
    await callStatus("completed", { CallDuration: String(duration) });
  }

  demo.events.on("callCreated", (call: DemoCall) => {
    runCall(call).catch((err: Error) => {
      if (err.message !== "hung up") console.error(`[demo] scripted call ${call.sid} failed:`, err);
    });
  });
  demo.events.on("callHangup", (call: DemoCall) => hungUp.add(call.sid));

  // ── Fake Conversation Intelligence result, timed from the summary page ────
  app.addHook("onRequest", async (req) => {
    if (req.method !== "GET" || !req.url.startsWith("/summary")) return;
    const callSid = new URL(req.url, "http://demo").searchParams.get("callSid");
    if (!callSid || summaryScheduled.has(callSid) || scenario === "no-summary") return;
    summaryScheduled.add(callSid);
    const scheduledEpoch = epoch;

    setTimeout(() => {
      if (epoch !== scheduledEpoch) return;
      const { item = "drink", ordered = false } = outcomes.get(callSid) ?? {};
      const text = ordered
        ? `The caller asked what goes into the ${item}, learned what Twilio does, and ordered the ${item}. They were friendly and upbeat throughout. (Demo summary)`
        : `The caller asked what goes into the ${item}, then had to leave before ordering. (Demo summary)`;
      app.inject({
        method: "POST",
        url: "/intelligence-results",
        payload: {
          operatorResults: [
            { operator: { displayName: "Sentiment" }, outputFormat: "CLASSIFICATION", result: { label: ordered ? "positive" : "neutral" }, referenceIds: [callSid] },
            { operator: { displayName: "Summary" }, outputFormat: "TEXT", result: { text }, referenceIds: [callSid] },
          ],
        },
      }).catch((err) => console.error("[demo] fake intelligence result failed:", err));
    }, SUMMARY_DELAY_MS);
  });

  // ── "DEMO" badge on every HTML page, so a demo is never mistaken for the booth ─
  app.addHook("onSend", async (_req, reply, payload) => {
    const type = String(reply.getHeader("content-type") ?? "");
    if (!type.includes("text/html") || typeof payload !== "string") return payload;
    const badge =
      `<div id="demoBadge" style="position:fixed;left:12px;bottom:12px;z-index:2147483647;padding:4px 10px;` +
      `border-radius:999px;background:#F22F46;color:#fff;font:600 12px/1.4 system-ui,sans-serif;` +
      `letter-spacing:.06em;opacity:.9;pointer-events:none">DEMO · ${scenario}</div>`;
    return payload.replace("</body>", `${badge}</body>`);
  });

  // ── Controls for tests and demos ──────────────────────────────────────────
  app.get("/demo/scenario", async () => ({ scenario, scenarios: SCENARIOS }));
  app.post("/demo/scenario", async (req, reply) => {
    const requested = (req.body as { scenario?: string } | undefined)?.scenario ?? "";
    if (!(requested in SCENARIOS)) {
      return reply.code(400).send({ error: `Unknown scenario. Use one of: ${Object.keys(SCENARIOS).join(", ")}` });
    }
    scenario = requested as Scenario;
    return { scenario };
  });
  app.get("/demo/calls", async () => [...demo.calls.values()].map(({ sid, to, url }) => ({ sid, to, url })));
  app.post("/demo/reset", async () => {
    epoch++;
    hungUp.clear();
    outcomes.clear();
    summaryScheduled.clear();
    scenario = DEFAULT_SCENARIO;
    resetSampleOrders();
    resetMixologist();
    demo.reset();
    return { ok: true, scenario };
  });

  // ── Mixologist stand-in ───────────────────────────────────────────────────
  // The read API follows the real one (twilio-labs/twilio-mixologist, "Read
  // API"): Basic auth (the header the booth sends for every Mixologist call)
  // and ?state=OPEN|CLOSED as the only query parameter.
  // Edits made through /demo/mixologist/control are kept in a file next to the
  // Sync state, so they survive the restart an /admin save triggers (as real
  // Mixologist data would). /demo/reset throws them away.
  const editsFile = process.env.DEMO_STATE_FILE ? `${process.env.DEMO_STATE_FILE}.mixologist-events` : null;
  const loadEvents = () =>
    JSON.parse(readFileSync(editsFile && existsSync(editsFile) ? editsFile : new URL("./events.json", import.meta.url), "utf8")) as MixologistEvent[];
  const saveEvents = () => { if (editsFile) writeFileSync(editsFile, JSON.stringify(mixologistEvents)); };
  let mixologistEvents = loadEvents();
  let mixologistDown = false;
  function resetMixologist() {
    if (editsFile) rmSync(editsFile, { force: true });
    mixologistEvents = loadEvents();
    mixologistDown = false;
  }

  const readApiError = (reply: FastifyReply, code: number, message: string) =>
    reply.code(code).header("Cache-Control", "no-store").send(message);
  const authorized = (req: FastifyRequest) =>
    req.headers.authorization === mixologistAuthHeader(process.env.MIXOLOGIST_AUTH ?? "");

  app.get("/demo/mixologist/api/event", async (req, reply) => {
    if (mixologistDown) return readApiError(reply, 503, "Service unavailable");
    if (!authorized(req)) return readApiError(reply, 401, "Unauthorized");
    const query = req.query as Record<string, string>;
    const state = query.state;
    if (Object.keys(query).some((k) => k !== "state") || (state !== undefined && state !== "OPEN" && state !== "CLOSED")) {
      return readApiError(reply, 400, "Only ?state=OPEN|CLOSED is supported");
    }
    const events = mixologistEvents
      .filter((e) => !state || e.state === state)
      .sort((a, b) => a.title.localeCompare(b.title));
    return reply.header("Cache-Control", "no-store").send({ events });
  });
  app.get("/demo/mixologist/api/event/:slug", async (req, reply) => {
    if (mixologistDown) return readApiError(reply, 503, "Service unavailable");
    if (!authorized(req)) return readApiError(reply, 401, "Unauthorized");
    const event = mixologistEvents.find((e) => e.slug === (req.params as { slug: string }).slug);
    if (!event) return readApiError(reply, 404, "Not found");
    return reply.header("Cache-Control", "no-store").send(event);
  });

  // Tests: make the fake fail (down), hide events (hidden slugs 404) or edit one.
  // /demo/reset undoes all of it. Edits and hidden events survive the restart an
  // /admin save triggers; "down" does not.
  app.post("/demo/mixologist/control", async (req) => {
    const body = (req.body ?? {}) as {
      down?: boolean;
      hide?: string[];
      edit?: { slug: string; title?: string; modifiers?: string[]; items?: MixologistEvent["items"] };
    };
    if (body.down !== undefined) mixologistDown = body.down;
    if (body.hide) mixologistEvents = mixologistEvents.filter((e) => !body.hide!.includes(e.slug));
    if (body.edit) {
      const { slug, ...patch } = body.edit;
      mixologistEvents = mixologistEvents.map((e) => (e.slug === slug ? { ...e, ...patch } : e));
    }
    if (body.hide || body.edit) saveEvents();
    return { down: mixologistDown, events: mixologistEvents.map((e) => e.slug) };
  });

  let nextOrderNumber = 101;
  app.post("/demo/mixologist/api/order", async (req) => {
    const { event, order } = req.body as { event: string; order: { item: string; modifiers: string[] } };
    const key = nextOrderNumber++;
    const modifiers = order.modifiers.length ? ` (${order.modifiers.join(", ")})` : "";
    console.log(`[demo] Mixologist: order #${key} for ${event}: ${order.item}${modifiers}`);
    return { key };
  });

  // ── Sync bridge for the browser stand-in ──────────────────────────────────
  app.get("/demo/sync/maps/:map/items/:key", async (req, reply) => {
    const { map, key } = req.params as { map: string; key: string };
    const data = demo.getSyncItem(map, key);
    if (data === undefined) return reply.code(404).send({ error: "not found" });
    return data;
  });

  const streams = new Set<ServerResponse>();
  app.get("/demo/sync/maps/:map/events", (req, reply) => {
    const { map } = req.params as { map: string };
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
    const send = (key: string, data: unknown) => res.write(`data: ${JSON.stringify({ key, data })}\n\n`);
    const onUpdate = (e: { mapName: string; key: string; data: unknown }) => {
      if (e.mapName === map) send(e.key, e.data);
    };
    demo.events.on("syncItemUpdated", onUpdate);
    streams.add(res);
    req.raw.on("close", () => {
      demo.events.off("syncItemUpdated", onUpdate);
      streams.delete(res);
    });
    // Unlike real Sync, start by replaying the map's current items. A page
    // reads an item and only then subscribes, so a fast demo step could
    // otherwise land in between and be missed. The pages' handlers are
    // idempotent, so the replay is harmless.
    for (const [key, data] of Object.entries(demo.getSyncMap(map))) send(key, data);
  });
  // Open event streams would otherwise keep Ctrl-C waiting for them.
  app.addHook("preClose", async () => {
    for (const res of streams) res.end();
  });

  console.log(
    `[demo] Offline demo routes ready (scenario "${scenario}", step ${STEP_MS} ms, summary after ${SUMMARY_DELAY_MS} ms)`,
  );
}
