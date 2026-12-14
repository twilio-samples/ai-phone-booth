// Pure merge of admin-editable Sync overrides over env-var defaults. Only
// imports a type (erased at runtime) from sync.ts, so it stays dependency-free
// and can be unit tested without a Twilio client.

import type { BoothConfig } from "./sync.ts";
import { parseSipAddresses } from "./sipAddresses.ts";
import { isLanguage, parseLanguages, type Language } from "./i18n/index.ts";

// A stored list wins unless it is empty or holds nothing we support (e.g. a
// language removed in a later release); then LANGUAGES, then English.
function resolveLanguages(stored: unknown): Language[] {
  const valid = Array.isArray(stored) ? [...new Set(stored.filter(isLanguage))] : [];
  return valid.length ? valid : parseLanguages(process.env.LANGUAGES);
}

export function mergeBoothConfig(stored: BoothConfig) {
  const sipPhoneAddresses = parseSipAddresses(process.env.SIP_PHONE_ADDRESS ?? "");
  const sipPhoneAddress = stored.sipPhoneAddress && sipPhoneAddresses.includes(stored.sipPhoneAddress)
    ? stored.sipPhoneAddress
    : sipPhoneAddresses[0] ?? "";

  return {
    attractMode: stored.attractMode ?? (process.env.ATTRACT_MODE === "true"),
    allowPhoneNumberOverride: stored.allowPhoneNumberOverride ?? (process.env.ALLOW_PHONE_NUMBER_OVERRIDE === "true"),
    drinkType: (stored.drinkType || process.env.DRINK_TYPE || "coffee").toLowerCase(),
    eventName: stored.eventName || process.env.EVENT_NAME || "booth",
    eventDisplayName: (stored.eventDisplayName ?? process.env.EVENT_DISPLAY_NAME ?? "").trim(),
    menuItems: stored.menuItems || process.env.MENU_ITEMS || "",
    sipPhoneAddress,
    languages: resolveLanguages(stored.languages),
  };
}
