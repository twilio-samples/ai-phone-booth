// Validation for POST /api/admin/config, extracted out of frontend.ts so it
// can be unit tested without a running Fastify instance or Twilio client.

import { SUPPORTED_LANGUAGES, isLanguage, type Language } from "./i18n/index.ts";
import { snapshotFromEvent } from "./boothConfig.ts";
import { MODES, isMode, type MixologistEvent } from "./mixologist.ts";
import type { BoothConfig } from "./sync.ts";

// What the route found out about the event the admin asked for, so this module
// stays free of network code:
// - unchanged: no event was sent, or it is the one already stored. The stored
//   snapshot stays as it is and Mixologist is not contacted.
// - fetched: a different event, freshly fetched from Mixologist by the server.
// - failed: it could not be fetched; `message` says why.
export type EventResolution =
  | { status: "unchanged" }
  | { status: "fetched"; event: MixologistEvent }
  | { status: "failed"; message: string };

/**
 * The slug the server must fetch from Mixologist for this request, or null if
 * there is nothing to fetch (no slug sent, or it is already the stored event).
 * The browser only ever sends the slug; menu, mode and modifiers always come
 * from the server's own fetch.
 */
export function eventSlugToFetch(body: Record<string, unknown>, storedSlug: string | undefined): string | null {
  const requested = typeof body.eventSlug === "string" ? body.eventSlug.trim() : "";
  return requested && requested !== (storedSlug ?? "") ? requested : null;
}

/** Why a freshly fetched event cannot be selected, or null if it can (exists, OPEN or paused, supported mode, has a menu). */
export function eventProblem(event: MixologistEvent, requestedSlug: string): string | null {
  if (event.slug !== requestedSlug) return "Mixologist returned a different event than the one selected.";
  if (event.state !== "OPEN" && event.state !== "CLOSED") return "The event must be open or paused in Mixologist.";
  if (!isMode(event.mode)) return `The event's mode must be ${MODES.join(", ")}.`;
  if (event.items.length === 0) return "The event has no menu items in Mixologist.";
  return null;
}

export interface AdminConfigValidationResult {
  errors: Record<string, string>;
  config: BoothConfig | null;
}

export interface ValidateAdminConfigOptions {
  // Current SIP_PHONE_ADDRESS candidates — the set of values sipPhoneAddress
  // is allowed to be. Passed in rather than read from process.env here so
  // this module stays dependency-free and easily unit testable.
  sipPhoneAddresses: string[];
  event: EventResolution;
  // Stamped on a freshly fetched event's snapshot (tests pass a fixed time).
  now?: Date;
}

export function validateAdminConfig(
  body: Record<string, unknown>,
  options: ValidateAdminConfigOptions,
): AdminConfigValidationResult {
  const errors: Record<string, string> = {};

  if (typeof body.attractMode !== "boolean") errors.attractMode = "Must be true or false.";
  if (typeof body.allowPhoneNumberOverride !== "boolean") errors.allowPhoneNumberOverride = "Must be true or false.";

  if (body.useMockData !== undefined && typeof body.useMockData !== "boolean") errors.useMockData = "Must be true or false.";

  if (body.eventSlug !== undefined && typeof body.eventSlug !== "string") {
    errors.eventSlug = "Must be an event slug.";
  } else if (options.event.status === "failed") {
    errors.eventSlug = options.event.message;
  } else if (options.event.status === "fetched") {
    const problem = eventProblem(options.event.event, String(body.eventSlug ?? "").trim());
    if (problem) errors.eventSlug = problem;
  }

  const eventDisplayName = String(body.eventDisplayName ?? "").trim();
  if (eventDisplayName.length > 80) errors.eventDisplayName = "Must be 80 characters or fewer.";
  else if (/[<>]/.test(eventDisplayName)) errors.eventDisplayName = "Cannot contain < or > characters.";

  const sipPhoneAddress = String(body.sipPhoneAddress ?? "").trim();
  if (!options.sipPhoneAddresses.includes(sipPhoneAddress)) {
    errors.sipPhoneAddress = options.sipPhoneAddresses.length
      ? `Must be one of the configured SIP addresses: ${options.sipPhoneAddresses.join(", ")}.`
      : "No SIP addresses are configured (set SIP_PHONE_ADDRESS).";
  }

  // Order matters: the first language is the default one.
  const languages: Language[] = [];
  if (!Array.isArray(body.languages) || body.languages.length === 0) {
    errors.languages = "Pick at least one language.";
  } else if (!body.languages.every(isLanguage)) {
    errors.languages = `Languages must be from: ${SUPPORTED_LANGUAGES.join(", ")}.`;
  } else if (new Set(body.languages).size !== body.languages.length) {
    errors.languages = "Each language can only be listed once.";
  } else {
    languages.push(...body.languages);
  }

  if (Object.keys(errors).length > 0) {
    return { errors, config: null };
  }

  return {
    errors: {},
    config: {
      attractMode: body.attractMode as boolean,
      allowPhoneNumberOverride: body.allowPhoneNumberOverride as boolean,
      eventDisplayName,
      useMockData: body.useMockData === true,
      sipPhoneAddress,
      languages,
      ...(options.event.status === "fetched" ? snapshotFromEvent(options.event.event, options.now) : {}),
    },
  };
}
