// Booth languages: which ones exist, how a language is chosen, and every
// string the guest-facing pages and the call's welcome greeting use. Pure and
// dependency-free (apart from escapeHtml) so it can be unit tested without
// booting the app.
//
// To add a language: create i18n/<code>.ts typed `Record<StringKey, string>`
// (the compiler lists what's missing), then add it to SUPPORTED_LANGUAGES,
// LANGUAGE_NAMES and STRINGS below.

import { escapeHtml } from "../html.ts";
import { de } from "./de.ts";
import { en, type StringKey } from "./en.ts";
import { enAU } from "./en-au.ts";
import { enUK } from "./en-uk.ts";
import { es } from "./es.ts";
import { fr } from "./fr.ts";

export type { StringKey };

export const SUPPORTED_LANGUAGES = ["en", "en-uk", "en-au", "de", "es", "fr"] as const;
export type Language = (typeof SUPPORTED_LANGUAGES)[number];

// Each language's own name, as shown in the switch.
export const LANGUAGE_NAMES: Record<Language, string> = {
  en: "English",
  "en-uk": "English (UK)",
  "en-au": "English (Australia)",
  de: "Deutsch",
  es: "Español",
  fr: "Français",
};

// The flag shown next to each name in the switch. A flag stands for a country,
// not a language; these are the usual picks.
export const LANGUAGE_FLAGS: Record<Language, string> = {
  en: "🇺🇸",
  "en-uk": "🇬🇧",
  "en-au": "🇦🇺",
  de: "🇩🇪",
  es: "🇪🇸",
  fr: "🇫🇷",
};

const STRINGS: Record<Language, Record<StringKey, string>> = { en, "en-uk": enUK, "en-au": enAU, de, es, fr };

export const DEFAULT_LANGUAGES: Language[] = ["en"];

export function isLanguage(value: unknown): value is Language {
  return typeof value === "string" && (SUPPORTED_LANGUAGES as readonly string[]).includes(value);
}

/**
 * Parses a LANGUAGES-style list ("en, de,fr"). The first entry is the default
 * language. Unknown codes and duplicates are dropped; an empty result falls
 * back to English.
 */
export function parseLanguages(raw: string | undefined | null): Language[] {
  const codes = (raw ?? "")
    .split(",")
    .map((code) => code.trim().toLowerCase())
    .filter(isLanguage);
  const unique = [...new Set(codes)];
  return unique.length ? unique : [...DEFAULT_LANGUAGES];
}

/** The requested language if it is enabled, otherwise the default (first enabled). */
export function resolveLanguage(requested: unknown, enabled: readonly Language[]): Language {
  const code = typeof requested === "string" ? requested.trim().toLowerCase() : "";
  return enabled.find((language) => language === code) ?? enabled[0] ?? DEFAULT_LANGUAGES[0];
}

// ─── translation ──────────────────────────────────────────────────────────────

type Params = Record<string, string | number>;

// Only placeholders that have a value are replaced, so ones meant for the
// page's own script ({message}, {number}) survive untouched.
function interpolate(template: string, params: Params): string {
  return template.replace(/\{(\w+)\}/g, (match, name: string) => (name in params ? String(params[name]) : match));
}

function drinkKey(drinkType: string): StringKey | null {
  return drinkType === "coffee" || drinkType === "smoothie" || drinkType === "drinks" ? `drink.${drinkType}` : null;
}

// Unknown drink types are treated as coffee for the persona (see agent.ts), but
// keep their raw name in sentences, as the English greeting always has.
function drinkTopic(language: Language, drinkType: string): string {
  const key = drinkKey(drinkType);
  return key ? STRINGS[language][key] : drinkType;
}

function roleLabel(language: Language, drinkType: string): string {
  const key = drinkKey(drinkType);
  return STRINGS[language][key ? (`role.${drinkType}` as StringKey) : "role.coffee"];
}

export type Translator = (key: StringKey, params?: Params) => string;

/**
 * A translator for one language and drink type. {drink}, {Drink} and {role}
 * are always available to the strings; `params` adds or overrides others.
 * Unknown keys throw, so a typo surfaces the first time a page renders.
 */
export function makeTranslator(language: Language, drinkType: string): Translator {
  const topic = drinkTopic(language, drinkType);
  const base: Params = {
    drink: topic,
    Drink: topic.charAt(0).toUpperCase() + topic.slice(1),
    role: roleLabel(language, drinkType),
  };
  return (key, params = {}) => {
    const template = STRINGS[language][key];
    if (template === undefined) throw new Error(`[i18n] Unknown string key "${key}"`);
    return interpolate(template, { ...base, ...params });
  };
}

/** The first thing Olivia says, as spoken by ConversationRelay and shown on the call page. */
export function welcomeGreeting(language: Language, drinkType: string, eventDisplayName: string | null): string {
  const t = makeTranslator(language, drinkType);
  return eventDisplayName ? t("greeting.event", { event: eventDisplayName }) : t("greeting.plain");
}

/** The start page's menu card text: the first five names, then "and more". */
export function menuSummary(t: Translator, names: readonly string[]): string {
  return names.slice(0, 5).join(", ") + (names.length > 5 ? ` ${t("menu.andMore")}` : "");
}

// ─── language of the call ─────────────────────────────────────────────────────

/**
 * A paragraph for the system prompt, so the model answers in the language the
 * guest picked (the welcome greeting is already spoken in it). Without it, a
 * short reply such as "Espresso" would be answered in English.
 */
export function conversationLanguageNote(language: Language): string {
  const name = LANGUAGE_NAMES[language];
  return `LANGUAGE: The guest chose ${name} on the booth screen, and your welcome greeting was spoken in ${name}. ` +
    `Speak ${name} with them, including after short replies such as a drink name. ` +
    `Switch only if they clearly speak another language. Menu item names stay as listed.`;
}

// ─── language switch ──────────────────────────────────────────────────────────

/**
 * The start page's language switch: a dropdown with one option per enabled
 * language, which navigates to /start?lang=… so the page is rendered in that
 * language. Empty when fewer than two languages are enabled.
 */
export function languageSwitchHtml(current: Language, enabled: readonly Language[], label: string): string {
  if (enabled.length < 2) return "";
  const options = enabled
    .map((language) =>
      `<option value="/start?lang=${language}" lang="${language}"${language === current ? " selected" : ""}>` +
      `${LANGUAGE_FLAGS[language]} ${escapeHtml(LANGUAGE_NAMES[language])}</option>`
    )
    .join("");
  return `<div class="lang-switch"><select aria-label="${escapeHtml(label)}" ` +
    `onchange="location.href=this.value">${options}</select></div>`;
}
