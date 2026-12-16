// The ElevenLabs voice Olivia speaks with, per guest language. Used when the
// call's ConversationRelay TwiML is built (twiml.ts), so each call gets the
// voice of the language its guest picked. Typed against `Language`, so adding a
// language does not compile until it has a voice.
//
// The value is what ConversationRelay's `voice` attribute takes:
// <ElevenLabs voice ID>-<model>[-<settings>]. All voices use the v4 model with
// its default settings (v4 takes no speed other than 1.0, so none is given).
// The voices are listed in the ElevenLabs Voice Library; Twilio's docs don't
// say which library voices ConversationRelay accepts, so check a new one with a
// real call before an event.
import type { Language } from "./i18n/index.ts";

export const VOICES: Record<Language, string> = {
  // Jessica, "Playful, Bright, Warm" (American; one of ElevenLabs' premade voices).
  en: "cgSgspJ2msm6clMCkdW9-v4",
  // The original Olivia voice (a young British voice, listed as "Amelia").
  "en-uk": "ZF6FPAbjXT4488VcRRnw-v4",
  // Charlotte, an Australian-accented voice, first set up for an event in Australia.
  "en-au": "aRlmTYIQo6Tlg5SlulGC-v4",
  // Ava, "Youthful, Authentic and Friendly".
  de: "AnvlJBAqSLDzEevYr9Ap-v4",
  // Cristina, "Empathetic Customer support" (Spain accent).
  es: "dNjJKg63Fr5AXwIdkATa-v4",
  // Amélie, "Young, Confident and Friendly" (Quebec French).
  fr: "UJCi4DDncuo0VJDSIegj-v4",
};
