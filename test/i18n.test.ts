import { describe, expect, it } from "vitest";
import {
  LANGUAGE_NAMES,
  SUPPORTED_LANGUAGES,
  isLanguage,
  conversationLanguageNote,
  languageSwitchHtml,
  makeTranslator,
  menuSummary,
  parseLanguages,
  resolveLanguage,
  welcomeGreeting,
} from "../i18n/index.ts";
import { en } from "../i18n/en.ts";
import { de } from "../i18n/de.ts";
import { es } from "../i18n/es.ts";
import { fr } from "../i18n/fr.ts";
import { enAU } from "../i18n/en-au.ts";
import { enUK } from "../i18n/en-uk.ts";
import { VOICES } from "../voices.ts";

const translations = { en, "en-uk": enUK, "en-au": enAU, de, es, fr } as Record<string, Record<string, string>>;
const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

describe("string files", () => {
  it("covers every supported language, and nothing else", () => {
    expect(Object.keys(translations).sort()).toEqual([...SUPPORTED_LANGUAGES].sort());
    expect(Object.keys(LANGUAGE_NAMES).sort()).toEqual([...SUPPORTED_LANGUAGES].sort());
  });

  it("has a voice for every language, and nothing else", () => {
    expect(Object.keys(VOICES).sort()).toEqual([...SUPPORTED_LANGUAGES].sort());
    for (const [language, voice] of Object.entries(VOICES)) expect(voice.trim(), language).not.toBe("");
  });

  for (const language of SUPPORTED_LANGUAGES) {
    it(`${language}: has exactly English's keys, none empty`, () => {
      expect(Object.keys(translations[language]).sort()).toEqual(Object.keys(en).sort());
      for (const [key, value] of Object.entries(translations[language])) {
        expect(value.trim(), key).not.toBe("");
      }
    });

    // {drink}, {Drink} and {role} are always supplied, so a translation may leave
    // them out when its grammar needs a different phrasing. The others carry
    // per-call values ({event}, {message}, {number}) that must not go missing.
    it(`${language}: keeps English's per-call {placeholders}, no more and no fewer`, () => {
      const supplied = new Set(["drink", "Drink", "role"]);
      for (const key of Object.keys(en)) {
        const english = placeholders((en as Record<string, string>)[key]);
        const translated = placeholders(translations[language][key]);
        expect(translated.filter((p) => !supplied.has(p)), `${language} ${key}`).toEqual(
          english.filter((p) => !supplied.has(p)),
        );
      }
    });
  }
});

describe("parseLanguages", () => {
  it("keeps order (first is the default), trims, lowercases and drops duplicates", () => {
    expect(parseLanguages(" DE, en ,de,fr")).toEqual(["de", "en", "fr"]);
  });

  it("ignores unknown codes", () => {
    expect(parseLanguages("klingon,es")).toEqual(["es"]);
  });

  it("falls back to English when nothing valid is given", () => {
    expect(parseLanguages(undefined)).toEqual(["en"]);
    expect(parseLanguages("")).toEqual(["en"]);
    expect(parseLanguages("xx,yy")).toEqual(["en"]);
  });

  it("returns a fresh array each time", () => {
    const a = parseLanguages("");
    a.push("de");
    expect(parseLanguages("")).toEqual(["en"]);
  });
});

describe("resolveLanguage", () => {
  it("returns the requested language when it is enabled", () => {
    expect(resolveLanguage("fr", ["en", "fr"])).toBe("fr");
    expect(resolveLanguage(" FR ", ["en", "fr"])).toBe("fr");
  });

  it("falls back to the first enabled language when it is missing, unknown or disabled", () => {
    expect(resolveLanguage(undefined, ["de", "en"])).toBe("de");
    expect(resolveLanguage("klingon", ["de", "en"])).toBe("de");
    expect(resolveLanguage("fr", ["de", "en"])).toBe("de");
    expect(resolveLanguage(["de"], ["en", "de"])).toBe("en");
  });
});

describe("isLanguage", () => {
  it("accepts only supported codes", () => {
    expect(isLanguage("de")).toBe(true);
    expect(isLanguage("DE")).toBe(false);
    expect(isLanguage("xx")).toBe(false);
    expect(isLanguage(undefined)).toBe(false);
  });
});

describe("makeTranslator", () => {
  it("fills {drink}, {Drink} and {role} for the booth mode and language", () => {
    expect(makeTranslator("en", "cocktail")("start.drinkCard.title")).toBe("Ask a drinks question");
    expect(makeTranslator("en", "barista")("call.task.drink")).toBe("Coffee question");
    expect(makeTranslator("en", "cocktail")("start.role")).toBe("Your AI Mixologist — powered by Twilio");
    expect(makeTranslator("de", "smoothie")("start.drinkCard.title")).toBe("Frag etwas zu Smoothies");
    expect(makeTranslator("fr", "barista")("start.drinkCard.title")).toBe("Posez une question sur le café");
  });

  it("leaves placeholders it has no value for, for the page's script to fill in", () => {
    expect(makeTranslator("en", "barista")("call.orderNumber")).toBe("Order #{number}");
    expect(makeTranslator("de", "barista")("start.error")).toBe("Fehler: {message}");
  });

  it("fills explicit params", () => {
    expect(makeTranslator("en", "barista")("call.orderNumber", { number: 7 })).toBe("Order #7");
  });

  it("treats an unknown mode like the persona does: barista role, raw name in sentences", () => {
    const t = makeTranslator("en", "tea");
    expect(t("start.role")).toContain("Barista");
    expect(t("start.drinkCard.title")).toBe("Ask a tea question");
  });

  it("throws on an unknown key", () => {
    expect(() => makeTranslator("en", "barista")("nope" as never)).toThrow(/Unknown string key/);
  });
});

describe("welcomeGreeting", () => {
  // These are the exact greetings the app spoke before it was translatable.
  it("is unchanged in English", () => {
    expect(welcomeGreeting("en", "barista", null)).toBe(
      "Hi, I'm Olivia. I can answer your Twilio questions or help with a coffee question. What's on your mind?",
    );
    expect(welcomeGreeting("en", "cocktail", "SIGNAL Berlin")).toBe(
      "Welcome to SIGNAL Berlin! I'm Olivia. I can answer your Twilio questions or help with a drinks question. What's on your mind?",
    );
  });

  it("is localized, with and without an event name", () => {
    expect(welcomeGreeting("de", "cocktail", "SIGNAL Berlin")).toBe(
      "Willkommen bei SIGNAL Berlin! Ich bin Olivia. Ich beantworte deine Twilio-Fragen oder helfe dir bei Fragen zu Cocktails. Was kann ich für dich tun?",
    );
    expect(welcomeGreeting("es", "barista", null)).toContain("preguntas sobre café");
    expect(welcomeGreeting("fr", "smoothie", null)).toContain("une question sur les smoothies");
  });
});

describe("menuSummary", () => {
  const t = makeTranslator("de", "barista");
  it("lists up to five items", () => {
    expect(menuSummary(t, ["A", "B"])).toBe("A, B");
    expect(menuSummary(t, ["A", "B", "C", "D", "E"])).toBe("A, B, C, D, E");
  });

  it("adds the translated 'and more' after five", () => {
    expect(menuSummary(t, ["A", "B", "C", "D", "E", "F"])).toBe("A, B, C, D, E und mehr");
    expect(menuSummary(makeTranslator("en", "barista"), ["A", "B", "C", "D", "E", "F"])).toBe("A, B, C, D, E and more");
  });
});

describe("languageSwitchHtml", () => {
  it("is empty when fewer than two languages are enabled", () => {
    expect(languageSwitchHtml("en", ["en"], "Language")).toBe("");
    expect(languageSwitchHtml("en", [], "Language")).toBe("");
  });

  it("lists every enabled language with its flag and own name, in order, and selects the current one", () => {
    const html = languageSwitchHtml("de", ["en", "de", "fr"], "Sprache");
    expect(html).toContain('aria-label="Sprache"');
    expect([...html.matchAll(/value="([^"]+)"/g)].map((m) => m[1])).toEqual(["/start?lang=en", "/start?lang=de", "/start?lang=fr"]);
    expect(html).toContain('<option value="/start?lang=de" lang="de" selected>🇩🇪 Deutsch</option>');
    expect(html).toContain("🇺🇸 English</option>");
    expect(html.match(/selected/g)).toHaveLength(1);
    expect(html).not.toContain("Español");
  });
});

describe("conversationLanguageNote", () => {
  it("names the language the guest chose, in English, for every language", () => {
    for (const language of SUPPORTED_LANGUAGES) {
      expect(conversationLanguageNote(language)).toContain(`chose ${LANGUAGE_NAMES[language]} `);
    }
  });

  it("keeps short replies in that language and allows switching only for a clear change", () => {
    const note = conversationLanguageNote("es");
    expect(note).toContain("short replies");
    expect(note).toContain("clearly speak another language");
  });
});
