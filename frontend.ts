/**
 * Frontend API layer — all routes and WebSockets for the booth display.
 * Imported by server.ts and registered on the shared Fastify instance.
 */

import { readFileSync } from "fs";
import { fileURLToPath } from "url";
import { join, dirname } from "path";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import twilio from "twilio";
import { welcomeGreetingFor, setCallLanguage, forgetCallLanguage, boothMode, drinkIcon, venueLabel, menuNames } from "./agent.ts";
import { updateCallTracker, getSyncItem, SYNC_MAP_NAME, SYNC_ITEM_TTL, getBoothConfigOrThrow, writeBoothConfig, readRetryEntry, writeRetryEntry, deleteRetryEntry, type CallTrackerItem, type CintelSummary } from "./sync.ts";
import { resolvedConfig } from "./config.ts";
import { compareWithSnapshot, mergeBoothConfig, readSnapshot, type SnapshotStatus, snapshotFromEvent, withSnapshot } from "./boothConfig.ts";
import { heroImageForMode } from "./heroImage.ts";
import { getEvent, isMixologistConfigured, listEvents, MixologistError, toEventListEntry, type MixologistEvent } from "./mixologist.ts";
import { placeOrder } from "./orders.ts";
import { SAMPLE_BOOTH } from "./sampleMode.ts";
import { nextRetryDelayMs, shouldRetryCall } from "./callRetry.ts";
import { escapeHtml } from "./html.ts";
import { eventProblem, eventSlugToFetch, validateAdminConfig, type EventResolution } from "./adminConfigValidation.ts";
import { parseSipAddresses } from "./sipAddresses.ts";
import {
  LANGUAGE_NAMES, SUPPORTED_LANGUAGES, isLanguage, languageSwitchHtml, makeTranslator, menuSummary, resolveLanguage,
  type Language, type StringKey, type Translator,
} from "./i18n/index.ts";
import { localizedTwimlUrl } from "./twiml.ts";
import { publicOrigin } from "./publicUrl.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
// A JS string literal that is safe to drop into an inline <script>.
function jsLiteral(s: string): string {
  return JSON.stringify(s).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
}

/**
 * Reads a page from public/ and fills in its %%VARS%%. With a translator, it
 * also fills in the page's strings: %%t:key%% becomes the HTML-escaped text,
 * %%j:key%% a JS string literal (for use inside <script>). Unknown keys throw.
 */
function serveTemplated(file: string, vars: Record<string, string>, t?: Translator): string {
  let html = readFileSync(join(__dirname, "public", file), "utf8");
  for (const [k, v] of Object.entries(vars)) html = html.replaceAll(`%%${k}%%`, v);
  if (t) {
    html = html.replace(/%%([tj]):([\w.]+)%%/g, (_, kind: string, key: string) =>
      kind === "t" ? escapeHtml(t(key as StringKey)) : jsLiteral(t(key as StringKey)));
  }
  return html;
}

function buildHeader(heroImage: string, venueLabel: string, rightSlot: string, t: Translator, linked = false): string {
  return serveTemplated("_header.html", {
    HERO_IMAGE:        heroImage,
    VENUE_LABEL:       venueLabel,
    HEADER_RIGHT:      rightSlot,
    HEADER_LINK_START: linked ? `<a href="/start" style="display:flex;align-items:center;gap:14px;text-decoration:none;color:inherit;">` : "",
    HEADER_LINK_END:   linked ? `</a>` : "",
  }, t);
}

// ─── types ────────────────────────────────────────────────────────────────────

interface OperatorResult {
  operator: { displayName: string };
  outputFormat: "CLASSIFICATION" | "TEXT";
  result: { label?: string; text?: string };
  referenceIds?: string[];
}

// ─── helpers ──────────────────────────────────────────────────────────────────

function getTwilio() {
  return twilio(process.env.TWILIO_API_KEY!, process.env.TWILIO_API_SECRET!, { accountSid: process.env.TWILIO_ACCOUNT_SID! });
}

// The base URL handed to Twilio for webhooks. Built by publicOrigin(), the same
// function /twiml-localized uses to check Twilio's signature (see publicUrl.ts).
function getPublicBaseUrl(req: FastifyRequest): string {
  const { proto, host } = publicOrigin(req.headers);
  if (host.startsWith("localhost") || host.startsWith("127.")) {
    return process.env.NGROK_BASE_URL!;
  }
  return `${proto}://${host}`;
}

// ─── basic auth ───────────────────────────────────────────────────────────────

function requireBasicAuth(req: FastifyRequest, reply: FastifyReply): boolean {
  const header = req.headers.authorization ?? "";
  if (header.startsWith("Basic ")) {
    const decoded = Buffer.from(header.slice(6), "base64").toString("utf8");
    const [user, pass] = decoded.split(":");
    const expectedUser = process.env.ADMIN_USER!;
    const expectedPass = process.env.ADMIN_PASS!;
    if (user === expectedUser && pass === expectedPass) return true;
  }
  reply
    .code(401)
    .header("WWW-Authenticate", 'Basic realm="Twilio Stats"')
    .send("Unauthorized");
  return false;
}

// A Mixologist failure as a readable JSON error (never a stack trace or a secret).
function mixologistFailure(reply: FastifyReply, err: unknown) {
  if (err instanceof MixologistError) {
    const status = err.kind === "not_found" ? 404 : err.kind === "not_configured" ? 503 : 502;
    return reply.code(status).send({ success: false, kind: err.kind, error: err.message });
  }
  console.error("[admin] Unexpected Mixologist error:", err);
  return reply.code(502).send({ success: false, kind: "unreachable", error: "Could not load data from Mixologist." });
}

// ─── plugin ───────────────────────────────────────────────────────────────────

// Retry state lives in a Sync map (see RETRY_MAP_NAME) so retry chains survive
// process restarts — a mid-chain restart used to leave the CallTracker stuck
// at status="calling" forever because the callback lost its retry context.

const TWILIO_TERMINAL_STATUSES = new Set(["completed", "failed", "busy", "no-answer", "canceled"]);

// Ring window for outbound SIP dials. Twilio's Calls-API default is 60 s.
// Booth callees rarely take that long, and shortening it lets us fail-fast
// on unresponsive endpoints so the retry chain can move on.
const CALL_TIMEOUT_SECONDS = 30;

// Belt-and-suspenders safety net for the admin dashboard's active-call count.
// A callStatus webhook can be lost (server down, ngrok stale, network blip)
// and leave a Sync item pinned at status="calling" or "in-progress" forever.
// At startup we ask Twilio's Voice API what really happened to each such call
// and reconcile the tracker accordingly.
export async function reconcileActiveCalls(): Promise<void> {
  const client = getTwilio();
  const syncServiceSid = process.env.TWILIO_SYNC_SERVICE_SID!;
  let items;
  try {
    items = await client.sync.v1.services(syncServiceSid)
      .syncMaps(SYNC_MAP_NAME).syncMapItems.list({ limit: 1000 });
  } catch (err: any) {
    if (err?.status !== 404) console.error("[reconcile] list error:", err);
    return;
  }
  const active = items.filter((i) => {
    const s = (i.data as CallTrackerItem).status;
    return s === "calling" || s === "in-progress";
  });
  if (active.length === 0) return;

  console.log(`[reconcile] Checking ${active.length} active call(s) against Twilio…`);
  for (const item of active) {
    const callSid = item.key;
    try {
      const call = await client.calls(callSid).fetch();
      if (!TWILIO_TERMINAL_STATUSES.has(call.status)) continue;
      const patch: Partial<CallTrackerItem> = {
        status: call.status === "completed" ? "completed" : "failed",
      };
      if (call.status === "completed" && call.duration) {
        const secs = parseInt(call.duration, 10);
        if (!isNaN(secs)) patch.duration = secs;
      }
      await updateCallTracker(callSid, patch);
      console.log(`[reconcile] ${callSid} → ${patch.status} (was ${call.status})`);
    } catch (err: any) {
      // If Twilio has no record of this call SID, treat the tracker as stale.
      if (err?.status === 404) {
        await updateCallTracker(callSid, { status: "failed" });
        console.log(`[reconcile] ${callSid} → failed (no Twilio record)`);
      } else {
        console.error(`[reconcile] ${callSid} error:`, err);
      }
    }
  }
}

export async function registerFrontendRoutes(app: FastifyInstance): Promise<void> {

  // ── Clean HTML routes ─────────────────────────────────────────────────────
  app.get("/", (_, reply) => reply.redirect("/start"));

  const heroImage = heroImageForMode(boothMode);

  // The pages render in the language in ?lang=, if it is enabled; otherwise in
  // the default (first enabled) one. /start links to /call and /summary with
  // the language, so a guest stays in theirs for the whole visit.
  const enabledLanguages = resolvedConfig.languages;
  const pageLanguage = (req: FastifyRequest): Language =>
    resolveLanguage((req.query as { lang?: unknown } | undefined)?.lang, enabledLanguages);

  app.get("/start", (req, reply) => {
    const language = pageLanguage(req);
    const t = makeTranslator(language, boothMode);
    const html = serveTemplated("start.html", {
      LANG:            language,
      LANG_SWITCH:     languageSwitchHtml(language, enabledLanguages, t("lang.label")),
      ATTRACT_MODE:    resolvedConfig.attractMode ? "true" : "false",
      ATTRACT_DEV:     process.env.ATTRACT_DEV  === "true" ? "true" : "false",
      ALLOW_PHONE_NUMBER_OVERRIDE: resolvedConfig.allowPhoneNumberOverride ? "true" : "false",
      VENUE_LABEL:     venueLabel,
      DRINK_ICON:      drinkIcon,
      MENU_SUMMARY:    escapeHtml(menuSummary(t, menuNames)),
      HERO_IMAGE:      heroImage,
    }, t);
    reply.type("text/html").send(html);
  });
  app.get("/call", (req, reply) => {
    const language = pageLanguage(req);
    const t = makeTranslator(language, boothMode);
    const header = buildHeader(heroImage, venueLabel,
      `<div class="header-badge" id="callStatus"><div class="dot"></div><span>${escapeHtml(t("header.connecting"))}</span></div>`, t);
    const html = serveTemplated("call.html", {
      LANG:            language,
      HEADER:          header,
      VENUE_LABEL:     venueLabel,
      HERO_IMAGE:      heroImage,
    }, t);
    reply.type("text/html").send(html);
  });
  app.get("/summary", (req, reply) => {
    const language = pageLanguage(req);
    const t = makeTranslator(language, boothMode);
    const header = buildHeader(heroImage, venueLabel,
      `<div class="header-done">${escapeHtml(t("header.complete"))}</div>`, t, true);
    const html = serveTemplated("summary.html", { LANG: language, HEADER: header, VENUE_LABEL: venueLabel }, t);
    reply.type("text/html").send(html);
  });

  // ── GET /intelligence-results (health check) ─────────────────────────────
  app.get("/intelligence-results", (_, reply) => {
    reply.send({ ok: true, service: "tac-voice", endpoint: "intelligence-results" });
  });

  // ── POST /intelligence-results (Conversation Intelligence results) ─────────────
  app.post("/intelligence-results", async (req) => {
    const body = req.body as { operatorResults?: OperatorResult[] } ?? {};
    if (!body.operatorResults?.length) return { ok: true };

    const cintel: CintelSummary = {};
    for (const r of body.operatorResults) {
      const name = r.operator?.displayName;
      if (name === "Sentiment") cintel.sentiment = r.result.label;
      if (name === "Summary")   cintel.summary   = r.result.text;
      // TODO: add handling for additional operators here (e.g. topics, entities)
    }

    const callSids = [...new Set(
      body.operatorResults.flatMap((r) => r.referenceIds ?? [])
    )];

    await Promise.all(callSids.map((callSid) => updateCallTracker(callSid, { cintel })));
    return { ok: true };
  });

  // ── POST /api/startBoothCall ───────────────────────────────────────────────
  app.post("/api/startBoothCall", async (req, reply) => {
    const body = req.body as Record<string, string> | undefined ?? {};
    const participantName: string = body.name ?? "Guest";
    const participantEmail: string = body.email ?? `guest-${Date.now()}@owlbeans.demo`;

    const client = getTwilio();
    const syncServiceSid = process.env.TWILIO_SYNC_SERVICE_SID!;
    const phoneOverride = body.phoneNumber?.trim();
    const sipAddress = (resolvedConfig.allowPhoneNumberOverride && phoneOverride)
      ? phoneOverride
      : resolvedConfig.sipPhoneAddress;
    const from = process.env.TWILIO_PHONE_NUMBER!;
    const ngrokBase = getPublicBaseUrl(req);
    // The language the guest picked on the start page: it sets the welcome
    // greeting, via the TwiML URL (which retries reuse, so they keep it too).
    const language = resolveLanguage(body.language, resolvedConfig.languages);
    const twimlUrl = localizedTwimlUrl(ngrokBase, language);

    // 1. Place outbound call — callSid is the session identifier
    let callSid: string;
    try {
      const call = await client.calls.create({
        to: sipAddress,
        from,
        url: twimlUrl,
        timeout: CALL_TIMEOUT_SECONDS,
        statusCallback: `${ngrokBase}/api/callStatus`,
        statusCallbackMethod: "POST",
        statusCallbackEvent: ["initiated", "ringing", "answered", "completed"],
      });
      callSid = call.sid;
      setCallLanguage(callSid, language);
      await writeRetryEntry(callSid, {
        originalCallSid: callSid,
        retryCount: 0,
        to: sipAddress,
        from,
        twimlUrl,
        statusCallbackUrl: `${ngrokBase}/api/callStatus`,
      });
    } catch (err) {
      console.error("[startBoothCall] Call error:", err);
      return reply.code(500).send({ success: false, error: String(err) });
    }

    // 2. Ensure callTracker map exists, then seed the item for this call
    try {
      await client.sync.v1.services(syncServiceSid).syncMaps(SYNC_MAP_NAME)
        .fetch().catch(() =>
          client.sync.v1.services(syncServiceSid).syncMaps.create({ uniqueName: SYNC_MAP_NAME })
        );
      await client.sync.v1.services(syncServiceSid)
        .syncMaps(SYNC_MAP_NAME).syncMapItems.create({
          key: callSid,
          ttl: SYNC_ITEM_TTL,
          data: {
            status: "calling",
            tasks: { order_placed: false, drink_question_asked: false, twilio_question_asked: false },
            history: [{ role: "ai", text: welcomeGreetingFor(language) }],
            language,
          } satisfies CallTrackerItem,
        });
    } catch (err) {
      console.error("[startBoothCall] Sync error:", err);
    }


    return { success: true, callSid };
  });

  // ── POST /api/getSyncToken ─────────────────────────────────────────────────
  app.post("/api/getSyncToken", async () => {
    const AccessToken = twilio.jwt.AccessToken;
    const SyncGrant = AccessToken.SyncGrant;
    const token = new AccessToken(
      process.env.TWILIO_ACCOUNT_SID!,
      process.env.TWILIO_API_KEY!,
      process.env.TWILIO_API_SECRET!,
      { identity: "booth-display", ttl: 3600 },
    );
    const grant = new SyncGrant({ serviceSid: process.env.TWILIO_SYNC_SERVICE_SID! });
    token.addGrant(grant);
    return { token: token.toJwt() };
  });

  // ── POST /api/callStatus (Twilio call status callback) ───────────────────
  app.post("/api/callStatus", async (req) => {
    const body = req.body as Record<string, string> ?? {};
    const callSid = body.CallSid;
    const callStatus = body.CallStatus;

    if (!callSid || !callStatus) return { ok: true };

    const entry = await readRetryEntry(callSid);
    const originalCallSid = entry?.originalCallSid ?? callSid;

    if (entry && shouldRetryCall(callStatus, entry.retryCount)) {
      const delayMs = nextRetryDelayMs();
      const sipCode = body.SipResponseCode ?? "";
      console.log(`[callStatus] ${callStatus}${sipCode ? ` (SIP ${sipCode})` : ""} on ${callSid} (attempt ${entry.retryCount + 1}/3) — retrying in ${delayMs}ms`);
      await new Promise(r => setTimeout(r, delayMs));
      try {
        const client = getTwilio();
        const newCall = await client.calls.create({
          to: entry.to,
          from: entry.from,
          url: entry.twimlUrl,
          timeout: CALL_TIMEOUT_SECONDS,
          statusCallback: entry.statusCallbackUrl,
          statusCallbackMethod: "POST",
          statusCallbackEvent: ["initiated", "ringing", "answered", "completed"],
        });
        await writeRetryEntry(newCall.sid, {
          originalCallSid,
          retryCount: entry.retryCount + 1,
          to: entry.to,
          from: entry.from,
          twimlUrl: entry.twimlUrl,
          statusCallbackUrl: entry.statusCallbackUrl,
        });
        await deleteRetryEntry(callSid);
        // The retry is a new call, and keeps the guest's language (the TwiML URL carries it).
        const retryLanguage = new URL(entry.twimlUrl).searchParams.get("lang");
        if (isLanguage(retryLanguage)) setCallLanguage(newCall.sid, retryLanguage);
        forgetCallLanguage(callSid);
        console.log(`[callStatus] Retry call placed: ${newCall.sid}`);
      } catch (err) {
        console.error("[callStatus] Retry call failed:", err);
        await updateCallTracker(originalCallSid, { status: "failed" });
      }
      return { ok: true };
    }

    const statusMap: Record<string, CallTrackerItem["status"]> = {
      initiated:     "calling",
      ringing:       "calling",
      "in-progress": "in-progress",
      answered:      "in-progress",
      completed:     "completed",
      failed:        "failed",
      busy:          "failed",
      "no-answer":   "failed",
    };

    const syncStatus = statusMap[callStatus];
    if (syncStatus) {
      const patch: Partial<CallTrackerItem> = { status: syncStatus };
      if (callStatus === "completed") {
        const raw = body.CallDuration ?? body.Duration ?? "";
        const secs = parseInt(raw, 10);
        if (!isNaN(secs)) patch.duration = secs;
      }
      // On terminal statuses, record the raw Twilio status + any SIP response
      // code so we can post-hoc distinguish gateway timeouts (no code) from
      // real 486/503 rejections when tuning retry behavior.
      if (callStatus === "completed" || callStatus === "failed" ||
          callStatus === "busy" || callStatus === "no-answer") {
        patch.terminalCallStatus = callStatus;
        if (body.SipResponseCode) patch.sipResponseCode = body.SipResponseCode;
        console.log(`[callStatus] Terminal ${callStatus}${body.SipResponseCode ? ` (SIP ${body.SipResponseCode})` : ""} for ${originalCallSid}`);
      }
      await updateCallTracker(originalCallSid, patch);
      if (callStatus === "completed" || callStatus === "failed") await deleteRetryEntry(callSid);
      if (["completed", "failed", "busy", "no-answer"].includes(callStatus)) forgetCallLanguage(callSid);
    }

    return { ok: true };
  });

  // ── POST /api/webhook/languageOperator ────────────────────────────────────
  app.post("/api/webhook/languageOperator", async (req) => {
    const body = req.body as Record<string, string> ?? {};
    const viSid = body.TranscriptSid ?? body.transcriptSid ?? "";
    const callSid = body.CallSid ?? body.callSid ?? "";
    if (viSid && callSid) await updateCallTracker(callSid, { viSid });
    return { ok: true };
  });

  // ── POST /api/attractCall (attract-mode: initiate call without user details) ─
  app.post("/api/attractCall", async (req, reply) => {
    const body = req.body as Record<string, string> | undefined ?? {};
    const client = getTwilio();
    const sipAddress = resolvedConfig.sipPhoneAddress;
    const from = process.env.TWILIO_PHONE_NUMBER!;
    const ngrokBase = getPublicBaseUrl(req);
    const syncServiceSid = process.env.TWILIO_SYNC_SERVICE_SID!;
    const language = resolveLanguage(body.language, resolvedConfig.languages);
    const twimlUrl = localizedTwimlUrl(ngrokBase, language);

    let callSid: string;
    try {
      const call = await client.calls.create({
        to: sipAddress,
        from,
        url: twimlUrl,
        timeout: CALL_TIMEOUT_SECONDS,
        statusCallback: `${ngrokBase}/api/callStatus`,
        statusCallbackMethod: "POST",
        statusCallbackEvent: ["initiated", "ringing", "answered", "completed"],
      });
      callSid = call.sid;
      setCallLanguage(callSid, language);
      await writeRetryEntry(callSid, {
        originalCallSid: callSid,
        retryCount: 0,
        to: sipAddress,
        from,
        twimlUrl,
        statusCallbackUrl: `${ngrokBase}/api/callStatus`,
      });
    } catch (err) {
      console.error("[attractCall] Call error:", err);
      return reply.code(500).send({ success: false, error: String(err) });
    }

    try {
      await client.sync.v1.services(syncServiceSid).syncMaps(SYNC_MAP_NAME)
        .fetch().catch(() =>
          client.sync.v1.services(syncServiceSid).syncMaps.create({ uniqueName: SYNC_MAP_NAME })
        );
      await client.sync.v1.services(syncServiceSid)
        .syncMaps(SYNC_MAP_NAME).syncMapItems.create({
          key: callSid,
          ttl: SYNC_ITEM_TTL,
          data: {
            status: "calling",
            tasks: { order_placed: false, drink_question_asked: false, twilio_question_asked: false },
            history: [{ role: "ai", text: welcomeGreetingFor(language) }],
            language,
          } satisfies CallTrackerItem,
        });
    } catch (err) {
      console.error("[attractCall] Sync error:", err);
    }

    return { success: true, callSid };
  });

  // ── POST /api/beans/drinkQuestions (AI tool callback) ────────────────────
  app.post("/api/beans/drinkQuestions", async (req) => {
    const callSid = (req.headers as Record<string, string>)["x-call-sid"] ?? "";
    const item = await getSyncItem(callSid).fetch();
    const current = item.data as CallTrackerItem;
    await updateCallTracker(callSid, { tasks: { ...current.tasks, drink_question_asked: true } });
    return { ok: true };
  });

  // ── POST /api/beans/twilioQuestion (AI tool callback) ────────────────────
  app.post("/api/beans/twilioQuestion", async (req) => {
    const callSid = (req.headers as Record<string, string>)["x-call-sid"] ?? "";
    const item = await getSyncItem(callSid).fetch();
    const current = item.data as CallTrackerItem;
    await updateCallTracker(callSid, { tasks: { ...current.tasks, twilio_question_asked: true } });
    return { ok: true };
  });

  // ── GET /stats (basic-auth protected dashboard) ───────────────────────────
  app.get("/stats", (req, reply) => {
    if (!requireBasicAuth(req, reply)) return;
    reply.sendFile("stats.html");
  });

  // ── GET /api/stats (aggregated data from sync map) ────────────────────────
  app.get("/api/stats", async (req, reply) => {
    if (!requireBasicAuth(req, reply)) return;

    const client = getTwilio();
    const syncServiceSid = process.env.TWILIO_SYNC_SERVICE_SID!;

    const rawItems = await client.sync.v1.services(syncServiceSid)
      .syncMaps(SYNC_MAP_NAME).syncMapItems.list({ limit: 1000 });
    const items: CallTrackerItem[] = rawItems.map(i => i.data as CallTrackerItem);

    const total = items.length;
    const completed = items.filter(i => i.status === "completed");

    const orderRate      = total ? items.filter(i => i.tasks?.order_placed).length    / total : 0;
    const questionRate   = total ? items.filter(i => i.tasks?.drink_question_asked).length  / total : 0;
    const bothRate       = total ? items.filter(i => i.tasks?.order_placed && i.tasks?.drink_question_asked).length / total : 0;
    const twilioRate   = total ? items.filter(i => i.tasks?.twilio_question_asked).length       / total : 0;

    const msgCounts = items.map(i => (i.history ?? []).length);
    const avgMessages = total ? msgCounts.reduce((a, b) => a + b, 0) / total : 0;

    const withDuration = completed.filter(i => typeof i.duration === "number");
    const avgDuration  = withDuration.length
      ? withDuration.reduce((a, i) => a + i.duration!, 0) / withDuration.length
      : 0;

    const sentiment = { positive: 0, neutral: 0, negative: 0, unknown: 0 };
    for (const i of items) {
      const s = i.cintel?.sentiment;
      if (s === "positive" || s === "neutral" || s === "negative") sentiment[s]++;
      else sentiment.unknown++;
    }

    return { total, orderRate, questionRate, bothRate, twilioRate, avgMessages, avgDuration, sentiment, mode: boothMode };
  });

  // ── GET /admin (basic-auth protected config page) ─────────────────────────
  app.get("/admin", (req, reply) => {
    if (!requireBasicAuth(req, reply)) return;
    reply.sendFile("admin.html");
  });

  // ── GET /api/admin/config (current effective config + active call count) ──
  app.get("/api/admin/config", async (req, reply) => {
    if (!requireBasicAuth(req, reply)) return;

    const client = getTwilio();
    const syncServiceSid = process.env.TWILIO_SYNC_SERVICE_SID!;
    let stored;
    try {
      stored = await getBoothConfigOrThrow();
    } catch (err) {
      console.error("[admin] Failed to read booth config:", err);
      return reply.code(502).send({ error: "Could not read the booth config from Twilio Sync." });
    }
    const config = mergeBoothConfig(stored);
    const mixologistConfigured = isMixologistConfigured();
    const sipPhoneAddresses = parseSipAddresses(process.env.SIP_PHONE_ADDRESS ?? "");

    let activeCalls = 0;
    try {
      const rawItems = await client.sync.v1.services(syncServiceSid)
        .syncMaps(SYNC_MAP_NAME).syncMapItems.list({ limit: 1000 });
      activeCalls = rawItems.filter((i) => {
        const status = (i.data as CallTrackerItem).status;
        return status === "calling" || status === "in-progress";
      }).length;
    } catch (err) {
      console.error("[admin] Failed to count active calls:", err);
    }

    const supportedLanguages = SUPPORTED_LANGUAGES.map((code) => ({ code, name: LANGUAGE_NAMES[code] }));
    // Why the booth is in sample mode (null when an event is selected). The page
    // adds "no events available" itself once it has asked Mixologist for the list.
    const sampleModeReason = !config.sampleMode ? null
      : config.useMockData ? "mock_data_enabled"
      : mixologistConfigured ? "no_event_selected" : "mixologist_not_configured";
    return { config, activeCalls, sipPhoneAddresses, supportedLanguages, mixologist: { configured: mixologistConfigured }, sampleModeReason, sampleMenu: { items: SAMPLE_BOOTH.items, modifiers: SAMPLE_BOOTH.modifiers } };
  });

  // ── POST /api/admin/terminateActiveCalls (hang up + mark failed) ──────────
  app.post("/api/admin/terminateActiveCalls", async (req, reply) => {
    if (!requireBasicAuth(req, reply)) return;

    const client = getTwilio();
    const syncServiceSid = process.env.TWILIO_SYNC_SERVICE_SID!;

    const rawItems = await client.sync.v1.services(syncServiceSid)
      .syncMaps(SYNC_MAP_NAME).syncMapItems.list({ limit: 1000 });
    const active = rawItems.filter((i) => {
      const s = (i.data as CallTrackerItem).status;
      return s === "calling" || s === "in-progress";
    });

    let terminated = 0;
    for (const item of active) {
      const callSid = item.key;
      try {
        await client.calls(callSid).update({ status: "completed" });
        terminated++;
      } catch (err: any) {
        // The Twilio call may already be over (or never got past provisioning).
        // Log but continue — we still want to reconcile the tracker below.
        if (err?.status !== 404) console.error(`[terminate] hangup ${callSid} error:`, err);
      }
      await updateCallTracker(callSid, { status: "failed" });
    }

    return { success: true, terminated: active.length };
  });

  // ── GET /api/admin/mixologist/events (the event dropdown) ─────────────────
  app.get("/api/admin/mixologist/events", async (req, reply) => {
    if (!requireBasicAuth(req, reply)) return;
    if (!isMixologistConfigured()) return { configured: false, events: [] };
    try {
      const events = await listEvents();
      // How the saved event's snapshot compares with Mixologist right now (a Sync
      // read only; null if there is no saved event or Sync cannot be read).
      let saved: { slug: string; status: SnapshotStatus } | null = null;
      try {
        const snapshot = readSnapshot(await getBoothConfigOrThrow());
        if (snapshot) {
          saved = { slug: snapshot.eventSlug, status: compareWithSnapshot(events.find((e) => e.slug === snapshot.eventSlug), snapshot) };
        }
      } catch (err) {
        console.error("[admin] Failed to read booth config for the menu comparison:", err);
      }
      return { configured: true, events: events.map(toEventListEntry), saved };
    } catch (err) {
      return mixologistFailure(reply, err);
    }
  });

  // ── POST /api/admin/config (validate, persist to Sync, restart to apply) ──
  // The browser sends only the event's slug; the server fetches the event and
  // stores that snapshot. If the slug is the stored event's (or absent), the
  // stored snapshot is kept and Mixologist is not contacted.
  app.post("/api/admin/config", async (req, reply) => {
    if (!requireBasicAuth(req, reply)) return;

    const body = req.body as Record<string, unknown> ?? {};
    const sipPhoneAddresses = parseSipAddresses(process.env.SIP_PHONE_ADDRESS ?? "");

    // Reject a bad body before touching Sync or Mixologist.
    const early = validateAdminConfig(body, { sipPhoneAddresses, event: { status: "unchanged" } });
    if (!early.config) {
      return reply.code(400).send({ success: false, errors: early.errors });
    }

    let stored;
    try {
      stored = await getBoothConfigOrThrow();
    } catch (err) {
      console.error("[admin] Failed to read booth config:", err);
      return reply.code(502).send({ success: false, error: "Could not read the current booth config from Twilio Sync." });
    }
    const storedSnapshot = readSnapshot(stored);

    let event: EventResolution = { status: "unchanged" };
    // With mock data on, Mixologist is not contacted and the stored snapshot is kept.
    const slug = body.useMockData === true ? null : eventSlugToFetch(body, storedSnapshot?.eventSlug);
    if (slug) {
      try {
        event = { status: "fetched", event: await getEvent(slug) };
      } catch (err) {
        event = { status: "failed", message: err instanceof MixologistError ? err.message : "Could not load the event from Mixologist." };
        if (!(err instanceof MixologistError)) console.error("[admin] Mixologist lookup failed:", err);
      }
    }

    const { errors, config } = validateAdminConfig(body, { sipPhoneAddresses, event });
    if (!config) {
      return reply.code(400).send({ success: false, errors });
    }

    try {
      await writeBoothConfig(withSnapshot(config, event.status === "fetched" ? readSnapshot(config) : storedSnapshot));
    } catch (err) {
      console.error("[admin] Failed to write booth config:", err);
      return reply.code(500).send({ success: false, error: String(err) });
    }

    // With mock data on, a different event in the request is not saved; say so.
    const eventIgnored = body.useMockData === true && eventSlugToFetch(body, storedSnapshot?.eventSlug) !== null;
    reply.send({ success: true, restarting: true, ...(eventIgnored && { eventIgnored: true }) });
    // Give the response time to flush before the process exits. docker-compose's
    // restart:unless-stopped (or an equivalent supervisor in production) brings
    // the process back up, which re-reads the Sync doc we just wrote.
    setTimeout(() => process.exit(0), 500);
  });

  // ── POST /api/admin/mixologist/refresh (re-fetch the stored event, restart) ─
  // On any failure (Mixologist down, event gone or hidden) the stored snapshot is
  // left untouched: a configured booth never falls back to sample mode.
  app.post("/api/admin/mixologist/refresh", async (req, reply) => {
    if (!requireBasicAuth(req, reply)) return;

    let stored;
    try {
      stored = await getBoothConfigOrThrow();
    } catch (err) {
      console.error("[admin] Failed to read booth config:", err);
      return reply.code(502).send({ success: false, error: "Could not read the booth config from Twilio Sync." });
    }
    if (stored.useMockData === true) {
      return reply.code(409).send({ success: false, kind: "mock_data", error: "The booth is using mock data. Turn it off (and apply) to refresh from Mixologist." });
    }
    const snapshot = readSnapshot(stored);
    if (!snapshot) {
      return reply.code(400).send({ success: false, error: "No event is selected, so there is nothing to refresh." });
    }

    let event: MixologistEvent;
    try {
      event = await getEvent(snapshot.eventSlug);
    } catch (err) {
      return mixologistFailure(reply, err);
    }
    const problem = eventProblem(event, snapshot.eventSlug);
    if (problem) {
      return reply.code(422).send({ success: false, kind: "unusable_event", error: problem });
    }

    try {
      await writeBoothConfig(withSnapshot(stored, snapshotFromEvent(event)));
    } catch (err) {
      console.error("[admin] Failed to write booth config:", err);
      return reply.code(500).send({ success: false, error: String(err) });
    }

    reply.send({ success: true, restarting: true });
    setTimeout(() => process.exit(0), 500);
  });

  // ── POST /api/beans/order (AI tool callback) ──────────────────────────────
  // Items and modifiers must belong to the active event (or the sample menu).
  // In sample mode nothing is sent anywhere: see orders.ts.
  app.post("/api/beans/order", async (req, reply) => {
    const headers = req.headers as Record<string, string>;
    const callSid = headers["x-call-sid"] ?? "";
    const body = req.body as { item?: unknown; modifiers?: unknown } ?? {};

    const result = await placeOrder(resolvedConfig, body, callSid);
    if (!result.ok) return reply.code(result.status).send({ error: result.error });

    try {
      const syncItem = await getSyncItem(callSid).fetch();
      const current = syncItem.data as CallTrackerItem;
      await updateCallTracker(callSid, {
        tasks: { order_placed: true, drink_question_asked: current.tasks.drink_question_asked, twilio_question_asked: current.tasks.twilio_question_asked },
      });
    } catch (err) {
      console.error("[order] Sync error:", err);
    }

    return { orderNumber: result.orderNumber };
  });

}
