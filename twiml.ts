/**
 * The TwiML Twilio fetches when an outbound booth call is answered, with the
 * welcome greeting in the language the guest picked on the start page.
 *
 * TAC's own /twiml route builds its greeting from a config fixed at server
 * start, so it can't vary per call. This route mirrors it (same forwarded-host
 * handling, signature check, WebSocket and callback URLs, and the same
 * voiceChannel.handleIncomingCall) and only swaps the greeting and the voice. TAC keeps
 * /twiml for anything else that points at it (default language).
 *
 * The language rides in the URL (`?lang=de`), so the retry chain, which reuses
 * the stored TwiML URL, keeps it too.
 */
import type { FastifyInstance } from "fastify";
import twilio from "twilio";
import type { ConversationRelayConfig, VoiceChannel } from "twilio-agent-connect";
import { resolveLanguage, type Language } from "./i18n/index.ts";
import { firstValue, publicOrigin } from "./publicUrl.ts";

export const LOCALIZED_TWIML_PATH = "/twiml-localized";

export function localizedTwimlUrl(baseUrl: string, language: Language): string {
  return `${baseUrl}${LOCALIZED_TWIML_PATH}?lang=${language}`;
}

// TAC's default webhook paths (server.ts doesn't override them).
const WS_PATH = "/ws";
const CONVERSATION_RELAY_CALLBACK_PATH = "/conversation-relay-callback";

export interface LocalizedTwimlOptions {
  voiceChannel: VoiceChannel;
  authToken: string;
  enabledLanguages: readonly Language[];
  /**
   * Where the call goes when the ConversationRelay session ends, when it hands
   * off to a Studio flow (TAC derives this from TWILIO_STUDIO_HANDOFF_FLOW_SID,
   * and its own /twiml uses it in place of the callback path). Unset: the
   * default callback path, as before.
   */
  studioHandoffUrl?: string;
  /** Everything TAC's /twiml uses, except the URL, the greeting and the voice. */
  relayConfig: Partial<Omit<ConversationRelayConfig, "url" | "voice">>;
  greetingFor: (language: Language) => string;
  /** The TTS voice for each language (the voice and greeting are the two per-call parts). */
  voiceFor: (language: Language) => string;
}

export function registerLocalizedTwiml(app: FastifyInstance, options: LocalizedTwimlOptions): void {
  const { voiceChannel, authToken, enabledLanguages, studioHandoffUrl, relayConfig, greetingFor, voiceFor } = options;

  app.post(LOCALIZED_TWIML_PATH, async (req, reply) => {
    // The same address frontend.ts used to build this URL (see publicUrl.ts).
    const { proto, host } = publicOrigin(req.headers);

    const signature = firstValue(req.headers["x-twilio-signature"]);
    const params = (req.body ?? {}) as Record<string, string>;
    if (!twilio.validateRequest(authToken, signature, `${proto}://${host}${req.url}`, params)) {
      return reply.code(403).send({ error: "Invalid webhook signature" });
    }

    const language = resolveLanguage((req.query as { lang?: unknown }).lang, enabledLanguages);
    const twiml = voiceChannel.handleIncomingCall({
      actionUrl: studioHandoffUrl ?? `${proto}://${host}${CONVERSATION_RELAY_CALLBACK_PATH}`,
      conversationRelayConfig: {
        url: `${proto === "https" ? "wss" : "ws"}://${host}${WS_PATH}`,
        ...relayConfig,
        voice: voiceFor(language),
        welcomeGreeting: greetingFor(language),
      },
    });
    return reply.type("application/xml").send(twiml);
  });
}
