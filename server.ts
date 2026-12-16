import "./loadEnv.ts";
import Fastify from "fastify";
import { TAC, TACConfig, TACServer, VoiceChannel, createLogger, studioVoiceHandoffUrl } from "twilio-agent-connect";
import type { ConversationRelayConfig } from "twilio-agent-connect";
import { clearConversation, handleMessage, promoteSession, warmSession, WELCOME_GREETING, welcomeGreetingFor } from "./agent.ts";
import { resolvedConfig } from "./config.ts";
import { registerLocalizedTwiml } from "./twiml.ts";
import { VOICES } from "./voices.ts";
import { reconcileActiveCalls, registerFrontendRoutes } from "./frontend.ts";

const silentLogger = createLogger({ level: "silent" });

const tac = await TAC.create({
  config: TACConfig.fromEnv(),
  logger: silentLogger,
});
const voiceChannel = new VoiceChannel(tac, { memoryMode: "always" });

tac.registerChannel(voiceChannel);

// Map conversationId → callSid so the agent can terminate calls
const callSidByConversationId = new Map<string, string>();
let pendingCallSid: string | undefined;
const pendingCallInfo = new Map<string, { agentPhone: string }>();

async function fixParticipantRoles(conversationId: string, agentPhone: string): Promise<void> {
  const apiKey = process.env.TWILIO_API_KEY!;
  const apiSecret = process.env.TWILIO_API_SECRET!;
  const auth = Buffer.from(`${apiKey}:${apiSecret}`).toString("base64");
  const base = "https://conversations.twilio.com";

  const listRes = await fetch(`${base}/v2/Conversations/${conversationId}/Participants`, {
    headers: { Authorization: `Basic ${auth}` },
  });
  if (!listRes.ok) return;

  type Participant = { id: string; type?: string; addresses?: Array<{ channel: string; address: string }> };
  const { participants } = await listRes.json() as { participants: Participant[] };

  for (const p of participants) {
    const voiceAddr = p.addresses?.find((a) => a.channel === "VOICE")?.address;
    if (!voiceAddr) continue;
    const targetType = voiceAddr === agentPhone ? "AI_AGENT" : "CUSTOMER";
    if (p.type === targetType) continue;
    await fetch(`${base}/v2/Conversations/${conversationId}/Participants/${p.id}`, {
      method: "PUT",
      headers: { Authorization: `Basic ${auth}`, "Content-Type": "application/json" },
      body: JSON.stringify({ type: targetType, addresses: p.addresses }),
    });
  }
}

voiceChannel.on("setup", ({ callSid, from }: { callSid: string; from?: string }) => {
  pendingCallSid = callSid;
  if (from) pendingCallInfo.set(callSid, { agentPhone: from });
  warmSession(callSid);
});

voiceChannel.on(
  "webSocketConnected",
  ({ conversationId }: { conversationId: string }) => {
    if (pendingCallSid) {
      callSidByConversationId.set(conversationId, pendingCallSid);
      promoteSession(pendingCallSid, conversationId, () => callSidByConversationId.get(conversationId));
      const info = pendingCallInfo.get(pendingCallSid);
      if (info) {
        pendingCallInfo.delete(pendingCallSid);
        fixParticipantRoles(conversationId, info.agentPhone)
          .catch((err: unknown) => console.error(`[${conversationId}] fixParticipantRoles failed:`, err));
      }
      pendingCallSid = undefined;
    }
  },
);

voiceChannel.on(
  "webSocketDisconnected",
  ({ conversationId }: { conversationId: string }) => {
    callSidByConversationId.delete(conversationId);
    pendingCallInfo.delete(conversationId);
  },
);

tac.onMessageReady(async ({ conversationId, message, memory, session }) => {
  const convId = conversationId as string;
  const stream = handleMessage(
    convId,
    message,
    memory,
    session,
    () => callSidByConversationId.get(convId),
  );
  
  await voiceChannel.sendStreamingResponse(conversationId, stream);
  return null;
});

tac.onConversationEnded(({ session }) => {
  clearConversation(session.conversationId as string);
});

// Shared by TAC's own /twiml route and our /twiml-localized route (twiml.ts),
// which only differ in the welcome greeting.
const conversationRelayConfig = {
  welcomeGreeting: WELCOME_GREETING,
  welcomeGreetingInterruptible: "any",
  // "multi" (the guest may speak any enabled language) needs Deepgram for speech
  // to text; Flux is Deepgram's conversational model, with its own turn
  // detection. Its multilingual variant covers en, de, es and fr.
  transcriptionProvider: "Deepgram",
  speechModel: "flux",
  language: "multi",
  elevenlabsTextNormalization: "on",
  ttsProvider: "ElevenLabs",
  // The voice for the default language; /twiml-localized sets the voice per language (voices.ts).
  voice: VOICES[resolvedConfig.languages[0]],
} satisfies Partial<Omit<ConversationRelayConfig, "url">>;

const app = Fastify({ logger: { level: "warn" }, trustProxy: true });

// Twilio webhooks POST application/x-www-form-urlencoded
app.addContentTypeParser(
  "application/x-www-form-urlencoded",
  { parseAs: "string" },
  (_, body, done) => {
    try {
      done(null, Object.fromEntries(new URLSearchParams(body as string)));
    } catch (err) {
      done(err as Error);
    }
  },
);

// startedAt tells /admin whether the server it is waiting for has restarted
// (a restart can finish between two of its polls).
const startedAt = new Date().toISOString();
app.get("/health", async () => ({ status: "ok", startedAt }));

// Frontend API routes + WebSocket handlers
await registerFrontendRoutes(app);

const tacConfig = tac.getConfig();

// The TwiML for booth calls, with the greeting in the guest's chosen language.
registerLocalizedTwiml(app, {
  voiceChannel,
  authToken: tacConfig.authToken,
  enabledLanguages: resolvedConfig.languages,
  // Like TAC's own /twiml: with a Studio handoff flow configured, the call goes
  // there when the ConversationRelay session ends.
  studioHandoffUrl: tacConfig.studioHandoffFlowSid
    ? studioVoiceHandoffUrl(tacConfig.accountSid, tacConfig.studioHandoffFlowSid)
    : undefined,
  relayConfig: conversationRelayConfig,
  greetingFor: welcomeGreetingFor,
  voiceFor: (language) => VOICES[language],
});

// Serve public/ folder (scenario.html, call.html, assets)
await app.register(import("@fastify/static"), {
  root: new URL("./public", import.meta.url).pathname,
  prefix: "/",
});

const server = new TACServer(tac, {
  fastifyInstance: app,
  port: process.env.PORT ? parseInt(process.env.PORT, 10) : 8000,
  conversationRelayConfig,
});
await server.start();

// Fire-and-forget: reconcile any leftover "calling"/"in-progress" tracker
// items against Twilio's Voice API so a callback lost across a restart
// doesn't leave the admin dashboard's active-call count wrong.
reconcileActiveCalls().catch((err) => console.error("[reconcile] failed:", err));
