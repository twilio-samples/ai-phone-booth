import { expect, test } from "@playwright/test";
import { welcomeGreeting } from "../i18n/index.ts";
import { SAMPLE_ITEMS } from "../sampleMode.ts";
import { postTwiml, welcomeGreetingOf } from "./twiml.ts";
import { VOICES } from "../voices.ts";

// The app project's server has LANGUAGES=en,de, no stored event (so it runs in
// sample mode, as a barista booth) and no event display name (see
// playwright.config.ts).

const SYNC_STUB = (status: string | null) => `window.Twilio = { Sync: { Client: function() {
  return { map: async () => ({
    get: async () => ${status ? `({ data: { status: "${status}" } })` : "null"},
    on: () => {},
  }) };
} } };`;

test.describe("guest language switch", () => {
  test.beforeEach(async ({ page }) => {
    // The pages load the Twilio Sync SDK from a CDN; stub it (see start.spec.ts).
    await page.route("https://media.twiliocdn.com/**", (route) =>
      route.fulfill({ status: 200, contentType: "application/javascript", body: SYNC_STUB(null) }));
  });

  test("shows a switch with every enabled language, English first and selected", async ({ page }) => {
    await page.goto("/start");

    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await expect(page.locator(".lang-switch option")).toHaveText(["🇺🇸 English", "🇩🇪 Deutsch"]);
    await expect(page.locator(".lang-switch select")).toHaveValue("/start?lang=en");
    await expect(page.locator("#startBtn")).toHaveText("Tap to Start");
  });

  test("choosing a language re-renders the page in it", async ({ page }) => {
    await page.goto("/start");
    await page.locator(".lang-switch select").selectOption({ label: "🇩🇪 Deutsch" });

    await expect(page).toHaveURL(/\/start\?lang=de$/);
    await expect(page.locator("html")).toHaveAttribute("lang", "de");
    await expect(page.locator("#startBtn")).toHaveText("Zum Starten tippen");
    await expect(page.locator(".identity-name")).toHaveText("Lerne Olivia kennen");
    await expect(page.locator(".identity-role")).toContainText("KI-Barista");
    await expect(page.locator(".card-title").first()).toHaveText("Frag etwas zu Kaffee");
    await expect(page.locator("#phoneInput")).toHaveAttribute("placeholder", "Deine Telefonnummer (optional)");
    await expect(page.locator(".lang-switch select")).toHaveValue("/start?lang=de");
    // Names (venue, menu items) are not translated.
    await expect(page.locator(".hero-brand-text")).toHaveText("Twilio Cafe");
    await expect(page.locator(".card.optional .card-desc")).toContainText(SAMPLE_ITEMS[0].title);
  });

  test("an unknown or not-enabled language falls back to the default", async ({ page }) => {
    for (const lang of ["xx", "fr", ""]) {
      await page.goto(`/start?lang=${lang}`);
      await expect(page.locator("html")).toHaveAttribute("lang", "en");
      await expect(page.locator("#startBtn")).toHaveText("Tap to Start");
    }
  });

  test("the chosen language goes to the call, and on to the call page", async ({ page }) => {
    let startBody: Record<string, unknown> | null = null;
    await page.route("**/api/startBoothCall", async (route) => {
      startBody = route.request().postDataJSON();
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ success: true, callSid: "CAe2e00000000000000000000000000000" }),
      });
    });
    // The (stubbed) tracker says the call is live, so the start page moves on.
    await page.route("https://media.twiliocdn.com/**", (route) =>
      route.fulfill({ status: 200, contentType: "application/javascript", body: SYNC_STUB("in-progress") }));

    await page.goto("/start?lang=de");
    await page.locator("#startBtn").click();

    await page.waitForURL(/\/call\?callSid=CAe2e0+&lang=de$/);
    expect(startBody).toMatchObject({ language: "de" });
    await expect(page.locator("html")).toHaveAttribute("lang", "de");
    await expect(page.locator("#task-question")).toContainText("Frage zu Kaffee");
    await expect(page.locator("#task-twilio")).toContainText("Twilio-Frage");
    await expect(page.locator("#task-order")).toContainText("Bestellung");
    await expect(page.locator("#callStatus")).toContainText("Live");
  });

  test("the summary page is shown in the chosen language, and starts the next guest in the default", async ({ page }) => {
    await page.goto("/summary?callSid=CAe2e00000000000000000000000000000&lang=de");

    await expect(page.locator("html")).toHaveAttribute("lang", "de");
    await expect(page.locator("#summaryText")).toHaveText("Zusammenfassung wird erstellt…");
    await expect(page.locator("#sentimentLabel")).toHaveText("Wird analysiert…");
    await expect(page.locator(".header-done")).toHaveText("✓ Anruf beendet");
    // The next guest starts again in the default language: no ?lang= on the way back.
    await expect(page.locator(".btn-return")).toHaveAttribute("href", "/start");
    await expect(page.locator(".btn-return")).toHaveText("Neues Gespräch starten");
  });

  test("attract mode places its call in the chosen language", async ({ page }) => {
    let attractBody: Record<string, unknown> | null = null;
    await page.route("**/api/attractCall", async (route) => {
      attractBody = route.request().postDataJSON();
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ success: true, callSid: "CAe2e00000000000000000000000000000" }),
      });
    });
    await page.clock.install();
    await page.goto("/start?lang=de");

    await page.clock.fastForward(20_000);
    await expect(page.locator("#attractOverlay")).toHaveClass(/visible/);
    await expect(page.locator(".attract-title")).toHaveText(/Hörer abnehmen und\s*mit unserer KI sprechen/);
    await expect.poll(() => attractBody).toMatchObject({ language: "de" });
  });
});

test.describe("POST /twiml-localized", () => {
  const AUTH_TOKEN = "test_auth_token";
  const URL = (lang?: string) => `http://localhost:8931/twiml-localized${lang === undefined ? "" : `?lang=${lang}`}`;

  test("rejects a request without a valid Twilio signature", async ({ request }) => {
    const res = await postTwiml(request, URL("de"), AUTH_TOKEN, { signature: "not-a-signature" });
    expect(res.status()).toBe(403);
  });

  test("rejects a signature made with another auth token", async ({ request }) => {
    const res = await postTwiml(request, URL("de"), "someone-elses-token");
    expect(res.status()).toBe(403);
  });

  test("returns ConversationRelay TwiML whose welcome greeting is in the requested language", async ({ request }) => {
    const res = await postTwiml(request, URL("de"), AUTH_TOKEN);
    expect(res.status()).toBe(200);
    expect(res.headers()["content-type"]).toContain("application/xml");

    const twiml = await res.text();
    expect(twiml).toContain("<ConversationRelay");
    expect(welcomeGreetingOf(twiml)).toBe(welcomeGreeting("de", "barista", null));
    expect(welcomeGreetingOf(twiml)).toContain("ich bin Olivia");
    // Everything but the greeting is what TAC's own /twiml serves.
    expect(twiml).toContain('url="ws://localhost:8931/ws"');
    expect(twiml).toContain('ttsProvider="ElevenLabs"');
    expect(twiml).toContain(`voice="${VOICES.de}"`); // the voice of the chosen language
    expect(twiml).toContain('language="multi"');
  });

  test("falls back to the default language when it is missing, unknown or not enabled", async ({ request }) => {
    for (const lang of [undefined, "xx", "fr", ""]) {
      const res = await postTwiml(request, URL(lang), AUTH_TOKEN);
      expect(res.status(), `lang=${lang}`).toBe(200);
      expect(welcomeGreetingOf(await res.text()), `lang=${lang}`).toBe(welcomeGreeting("en", "barista", null));
    }
  });
});
