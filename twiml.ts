/**
 * The TwiML Twilio fetches when an outbound booth call is answered, with the
 * welcome greeting in the language the guest picked on the start page.
 *
 * TAC's own /twiml route builds its greeting from a config fixed at server
 * start, so it can't vary per call. This route mirrors it (same forwarded-host
 * handling, signature check, WebSocket and callback URLs, and the same
 * voiceChannel.handleIncomingCall) and only swaps the greeting. TAC keeps
 * /twiml for anything else that points at it (default language).
 *
 * The language rides in the URL (`?lang=de`), so the retry chain, which reuses
 * the stored TwiML URL, keeps it too.
 */
import type { FastifyInstance } from "fastify";
import twilio from "twilio";
import type { ConversationRelayConfig, VoiceChannel } from "twilio-agent-connect";
import { resolveLanguage, type Language } from "./i18n/index.ts";

export const LOCALIZED_TWIML_PATH = "/twiml-localized";

export function localizedTwimlUrl(baseUrl: string, language: Language): string {
  return `${baseUrl}${LOCALIZED_TWIML_PATH}?lang=${language}`;
}

// TAC's default webhook paths (server.ts doesn't override them).
const WS_PATH = "/ws";
const CONVERSATION_RELAY_CALLBACK_PATH = "/conversation-relay-callback";

// Same parsing as TAC: first value of a possibly comma-separated proxy header.
function firstValue(header: string | string[] | undefined): string {
  const raw = Array.isArray(header) ? header[0] : header;
  return raw?.split(",")[0]?.trim() ?? "";
}

export interface LocalizedTwimlOptions {
  voiceChannel: VoiceChannel;
  authToken: string;
  enabledLanguages: readonly Language[];
  /** Everything TAC's /twiml uses, except the URL and the greeting. */
  relayConfig: Partial<Omit<ConversationRelayConfig, "url">>;
  greetingFor: (language: Language) => string;
}

export function registerLocalizedTwiml(app: FastifyInstance, options: LocalizedTwimlOptions): void {
  const { voiceChannel, authToken, enabledLanguages, relayConfig, greetingFor } = options;

  app.post(LOCALIZED_TWIML_PATH, async (req, reply) => {
    const proto = firstValue(req.headers["x-forwarded-proto"]) || "https";
    const host = firstValue(req.headers["x-forwarded-host"]) || firstValue(req.headers.host);

    const signature = firstValue(req.headers["x-twilio-signature"]);
    const params = (req.body ?? {}) as Record<string, string>;
    if (!twilio.validateRequest(authToken, signature, `${proto}://${host}${req.url}`, params)) {
      return reply.code(403).send({ error: "Invalid webhook signature" });
    }

    const language = resolveLanguage((req.query as { lang?: unknown }).lang, enabledLanguages);
    const twiml = voiceChannel.handleIncomingCall({
      actionUrl: `${proto}://${host}${CONVERSATION_RELAY_CALLBACK_PATH}`,
      conversationRelayConfig: {
        url: `${proto === "https" ? "wss" : "ws"}://${host}${WS_PATH}`,
        ...relayConfig,
        welcomeGreeting: greetingFor(language),
      },
    });
    return reply.type("application/xml").send(twiml);
  });
}
