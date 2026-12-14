import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { welcomeGreeting } from "../i18n/index.ts";
import { SAMPLE_ITEMS, SAMPLE_MODIFIERS } from "../sampleMode.ts";
import { postTwiml, welcomeGreetingOf } from "./twiml.ts";

// Runs against the offline demo server (scripts/demo/run.sh, see the "demo"
// project in playwright.config.ts): the real app code, with a fake Twilio and
// scripted calls instead of a SIP phone and OpenAI. The tests share that one
// in-memory server, so they run in order and each starts from /demo/reset.
test.describe.configure({ mode: "serial" });

const ADMIN_AUTH = "Basic " + Buffer.from("demo:demo").toString("base64");
// The demo starts without a stored event (DEMO_EVENT is empty), so it runs in
// sample mode: a barista booth with the built-in menu, whose orders are numbered
// 1, 2, 3 ... in memory. The /admin tests at the end pick events from the fake
// Mixologist. The first item is what the scripted caller orders, with the first
// milk option.
const ITEM = SAMPLE_ITEMS[0].title;
const MILK = SAMPLE_MODIFIERS[0];

// The pages carry the guest's language in the URL; these are the default (English) ones.
const CALL_URL = /\/call\?callSid=CA[0-9a-f]{32}&lang=en$/;
const SUMMARY_URL = /\/summary\?callSid=CA[0-9a-f]{32}&lang=en$/;

async function useScenario(request: APIRequestContext, scenario: string) {
  const res = await request.post("/demo/scenario", { data: { scenario } });
  expect(res.ok()).toBe(true);
}

async function startCall(page: Page) {
  await page.goto("/start");
  await page.locator("#startBtn").click();
}

// The page shows its role/venue from the persona; the admin test changes it.
async function brandText(request: APIRequestContext): Promise<string> {
  try {
    const html = await (await request.get("/start")).text();
    return /hero-brand-text">([^<]*)/.exec(html)?.[1] ?? "";
  } catch {
    return ""; // server is restarting
  }
}

test.beforeEach(async ({ request }) => {
  const res = await request.post("/demo/reset");
  expect(res.ok()).toBe(true);
});

test.describe("happy path", () => {
  test("start → scripted call → summary", async ({ page }) => {
    await page.goto("/start");
    await expect(page.locator(".identity-role")).toContainText("Barista");
    await expect(page.locator("#demoBadge")).toHaveText("DEMO · happy");
    await page.locator("#startBtn").click();

    // Call page: transcript streams in and every task gets ticked off.
    await page.waitForURL(CALL_URL);
    await expect(page.locator("#callStatus")).toContainText("Live");
    const feed = page.locator("#feed");
    await expect(feed).toContainText(`What's in the ${ITEM}?`);
    await expect(feed).toContainText("what does Twilio actually do?");
    await expect(feed).toContainText(`I'll have the ${ITEM} with ${MILK}, please.`);
    await expect(feed).toContainText(`your ${ITEM} is order number 1.`);
    for (const task of ["#task-question", "#task-twilio", "#task-order"]) {
      await expect(page.locator(task)).toHaveClass(/done/);
    }
    await expect(page.locator("#observationsList")).toContainText(`Curious about the ${ITEM}`);

    // Hang-up redirects to the summary, which waits for the (fake)
    // Conversation Intelligence result before showing it.
    await page.waitForURL(SUMMARY_URL);
    await expect(page.locator("#summaryText")).toHaveText("Generating summary…");
    await expect(page.locator("#summaryText")).toContainText(`ordered the ${ITEM}`);
    await expect(page.locator("#sentimentLabel")).toHaveText("Positive");
  });

  test("the call shows up in /stats", async ({ page, request }) => {
    await startCall(page);
    await page.waitForURL(SUMMARY_URL);
    await expect(page.locator("#sentimentLabel")).toHaveText("Positive");

    const res = await request.get("/api/stats", { headers: { Authorization: ADMIN_AUTH } });
    const stats = await res.json();
    expect(stats).toMatchObject({ total: 1, orderRate: 1, twilioRate: 1, sentiment: { positive: 1 } });
  });

  test("/demo/reset forgets every call", async ({ page, request }) => {
    await startCall(page);
    await page.waitForURL(CALL_URL);
    const stats = () => request.get("/api/stats", { headers: { Authorization: ADMIN_AUTH } }).then((r) => r.json());
    expect((await stats()).total).toBe(1);

    await request.post("/demo/reset");
    expect((await stats()).total).toBe(0);
  });
});

test.describe("call scenarios", () => {
  test("busy: retries, then shows the error and lets the visitor try again", async ({ page, request }) => {
    await useScenario(request, "busy");
    await startCall(page);

    await expect(page.locator("#statusMsg")).toContainText("the call couldn't connect");
    await expect(page.locator("#startBtn")).toHaveText("Try again");
    await expect(page.locator("#startBtn")).toBeEnabled();
    expect(page.url()).not.toMatch(/\/call/);
  });

  test("flaky: the first attempt isn't answered, the retry connects", async ({ page, request }) => {
    await useScenario(request, "flaky");
    await startCall(page);

    await page.waitForURL(CALL_URL);
    await expect(page.locator("#callStatus")).toContainText("Live");
    await expect(page.locator("#feed")).toContainText(`your ${ITEM} is order number 1.`);
    await page.waitForURL(SUMMARY_URL);
    await expect(page.locator("#sentimentLabel")).toHaveText("Positive");
  });

  test("hangup: asks one question, leaves without ordering", async ({ page, request }) => {
    await useScenario(request, "hangup");
    await startCall(page);

    await page.waitForURL(CALL_URL);
    await expect(page.locator("#feed")).toContainText("I have to run");
    await expect(page.locator("#task-question")).toHaveClass(/done/);
    await expect(page.locator("#task-order")).not.toHaveClass(/done/);
    await expect(page.locator("#task-twilio")).not.toHaveClass(/done/);

    await page.waitForURL(SUMMARY_URL);
    await expect(page.locator("#summaryText")).toContainText("had to leave before ordering");
    await expect(page.locator("#sentimentLabel")).toHaveText("Neutral");
  });

  test("no-summary: the page keeps waiting, then the idle timer returns to /start", async ({ page, request }) => {
    await useScenario(request, "no-summary");
    await page.clock.install();
    await startCall(page);

    await page.waitForURL(SUMMARY_URL);
    await expect(page.locator("#summaryText")).toHaveText("Generating summary…");

    // Real time would take 25 s: 15 s idle, then a 10 s countdown.
    await page.clock.runFor(16_000);
    await expect(page.locator("#inactOverlay")).toHaveClass(/visible/);
    await expect(page.locator("#summaryText")).toHaveText("Generating summary…");
    await page.clock.runFor(11_000);
    await page.waitForURL(/\/start$/);
  });
});

test.describe("languages", () => {
  // The demo server enables en, de, es and fr (DEMO_LANGUAGES); the booth is the sample barista one.
  const placedCalls = async (request: APIRequestContext) =>
    (await (await request.get("/demo/calls")).json()) as { sid: string; url: string }[];

  test("a guest picks Spanish: UI, call and greeting all follow", async ({ page, request }) => {
    await page.goto("/start");
    await expect(page.locator(".lang-switch option")).toHaveText(["🇺🇸 English", "🇩🇪 Deutsch", "🇪🇸 Español", "🇫🇷 Français"]);
    await page.locator(".lang-switch select").selectOption({ label: "🇪🇸 Español" });
    await expect(page).toHaveURL(/\/start\?lang=es$/);
    await expect(page.locator("#startBtn")).toHaveText("Toca para empezar");

    await page.locator("#startBtn").click();

    // Call page: Spanish UI, and the transcript opens with the Spanish greeting.
    await page.waitForURL(/\/call\?callSid=CA[0-9a-f]{32}&lang=es$/);
    await expect(page.locator("html")).toHaveAttribute("lang", "es");
    await expect(page.locator("#callStatus")).toContainText("En directo");
    await expect(page.locator("#task-twilio")).toContainText("Pregunta sobre Twilio");
    await expect(page.locator(".msg.ai .msg-bubble").first()).toHaveText(welcomeGreeting("es", "barista", null));
    await expect(page.locator("#feed")).toContainText(`your ${ITEM} is order number 1.`); // the scripted caller stays English
    for (const task of ["#task-question", "#task-twilio", "#task-order"]) {
      await expect(page.locator(task)).toHaveClass(/done/);
    }

    // Summary page: Spanish labels. The summary text itself comes from
    // Conversation Intelligence as written, so it stays as it is.
    await page.waitForURL(/\/summary\?callSid=CA[0-9a-f]{32}&lang=es$/);
    await expect(page.locator("#summaryText")).toHaveText("Generando resumen…");
    await expect(page.locator("#sentimentLabel")).toHaveText("Positivo");
    await expect(page.locator("#summaryText")).toContainText(`ordered the ${ITEM}`);
    await expect(page.locator(".btn-return")).toHaveText("Iniciar una nueva conversación");

    // ...and the call was placed with Spanish TwiML, whose greeting is what
    // Twilio speaks first. Fetch it the way Twilio would.
    const [call] = await placedCalls(request);
    expect(call.url).toBe("http://localhost:8932/twiml-localized?lang=es");
    const res = await postTwiml(request, call.url, "demo");
    expect(res.status()).toBe(200);
    expect(welcomeGreetingOf(await res.text())).toBe(welcomeGreeting("es", "barista", null));
  });

  test("the default language is used when the guest doesn't pick one", async ({ page, request }) => {
    await startCall(page);
    await page.waitForURL(/\/call\?callSid=CA[0-9a-f]{32}&lang=en$/);
    await expect(page.locator(".msg.ai .msg-bubble").first()).toHaveText(welcomeGreeting("en", "barista", null));

    const [call] = await placedCalls(request);
    expect(call.url).toBe("http://localhost:8932/twiml-localized?lang=en");
  });

  test("retries keep the language: every attempt uses the same TwiML URL", async ({ page, request }) => {
    await useScenario(request, "busy");
    await page.goto("/start?lang=de");
    await page.locator("#startBtn").click();
    await expect(page.locator("#statusMsg")).toHaveText(
      "Leider konnte der Anruf nicht verbunden werden. Bitte sag dem Team Bescheid.",
    );
    await expect(page.locator("#startBtn")).toHaveText("Erneut versuchen");

    const calls = await placedCalls(request);
    expect(calls).toHaveLength(3); // the call and its two retries
    for (const call of calls) expect(call.url).toBe("http://localhost:8932/twiml-localized?lang=de");
  });

  test("attract mode calls in the language the start page is showing", async ({ page, request }) => {
    await page.clock.install();
    await page.goto("/start?lang=fr");
    await page.clock.fastForward(20_000);
    await expect(page.locator(".attract-title")).toHaveText(/Décrochez pour parler\s*à notre IA/);

    await page.waitForURL(/\/call\?callSid=CA[0-9a-f]{32}&lang=fr$/);
    const [call] = await placedCalls(request);
    expect(call.url).toBe("http://localhost:8932/twiml-localized?lang=fr");
  });
});

test.describe("attract mode", () => {
  test("the idle popup places a call and opens the call page", async ({ page }) => {
    await page.clock.install();
    await page.goto("/start");
    await expect(page.locator("#attractOverlay")).not.toHaveClass(/visible/);

    await page.clock.fastForward(20_000);
    await expect(page.locator("#attractOverlay")).toHaveClass(/visible/);

    await page.waitForURL(CALL_URL);
    await expect(page.locator("#callStatus")).toContainText("Live");
  });
});

test.describe("sample mode", () => {
  test.use({ httpCredentials: { username: "demo", password: "demo" } });

  test("orders are numbered 1, then 2, and nothing is sent to Mixologist", async ({ page }) => {
    await startCall(page);
    await page.waitForURL(CALL_URL);
    await expect(page.locator("#feed")).toContainText(`your ${ITEM} is order number 1.`);
    await page.waitForURL(SUMMARY_URL);

    await startCall(page);
    await page.waitForURL(CALL_URL);
    await expect(page.locator("#feed")).toContainText(`your ${ITEM} is order number 2.`);
    await expect(page.locator("#feed")).not.toContainText("order number 10");
  });

  test("the order route accepts only sample items and milk options", async ({ request }) => {
    const order = (data: object) => request.post("/api/beans/order", { data });

    const unknownItem = await order({ item: "Irish Lovers", modifiers: [] });
    expect(unknownItem.status()).toBe(400);
    expect((await unknownItem.json()).error).toContain(ITEM);
    const unknownMilk = await order({ item: ITEM, modifiers: ["Soy milk"] });
    expect(unknownMilk.status()).toBe(400);
    expect((await unknownMilk.json()).error).toContain(MILK);

    // Rejected orders use up no number.
    expect(await (await order({ item: ITEM, modifiers: [MILK] })).json()).toEqual({ orderNumber: 1 });
    expect(await (await order({ item: ITEM, modifiers: [] })).json()).toEqual({ orderNumber: 2 });
  });

  test("/admin shows the banner and the sample menu", async ({ page }) => {
    await page.goto("/admin");
    await expect(page.locator("#sampleBanner")).toContainText("Sample mode: orders are not sent anywhere");
    await expect(page.locator("#sampleReason")).toHaveText("No event is selected.");
    await expect(page.locator("#eventSlug")).toHaveValue("");
    await expect(page.locator("#eventSummary")).toContainText(ITEM);
    await expect(page.locator("#eventSummary")).toContainText(MILK);
    await expect(page.locator("#refreshBtn")).toBeDisabled();
  });

  test("the fake Mixologist enforces the read API's auth and query rules", async ({ request }) => {
    expect((await request.get("/demo/mixologist/api/event")).status()).toBe(401);
    const auth = (credentials: string) => ({ Authorization: "Basic " + Buffer.from(credentials).toString("base64") });
    expect((await request.get("/demo/mixologist/api/event", { headers: auth("demo:demo:") })).status()).toBe(401);
    // The header the booth sends: base64 of MIXOLOGIST_AUTH as is. A trailing colon would be part of the password.
    const ok = await request.get("/demo/mixologist/api/event", { headers: auth("demo:demo") });
    expect(ok.status()).toBe(200);
    const { events } = await ok.json();
    expect(events.map((e: { slug: string }) => e.slug)).toEqual(["morning-brew", "paused-cafe", "signal-bar", "smoothie-lab"]);
    expect(new Set(events.map((e: { mode: string }) => e.mode))).toEqual(new Set(["barista", "cocktail", "smoothie"]));
    expect(events.some((e: { state: string }) => e.state === "CLOSED")).toBe(true);
    expect((await request.get("/demo/mixologist/api/event?state=CLOSED", { headers: auth("demo:demo") })).status()).toBe(200);
    expect((await request.get("/demo/mixologist/api/event?state=ENDED", { headers: auth("demo:demo") })).status()).toBe(400);
    expect((await request.get("/demo/mixologist/api/event?foo=1", { headers: auth("demo:demo") })).status()).toBe(400);
    expect((await request.get("/demo/mixologist/api/event/nope", { headers: auth("demo:demo") })).status()).toBe(404);
  });
});

// Last: these restart the server and leave the stored config changed, one test
// after the other.
test.describe("/admin", () => {
  test.setTimeout(120_000);

  const adminGet = async (request: APIRequestContext) =>
    (await request.get("/api/admin/config", { headers: { Authorization: ADMIN_AUTH } })).json();
  const adminSave = (request: APIRequestContext, data: object) =>
    request.post("/api/admin/config", { headers: { Authorization: ADMIN_AUTH }, data });
  const control = (request: APIRequestContext, data: object) => request.post("/demo/mixologist/control", { data });
  // The admin config as the API accepts it back, for one event.
  const saveEvent = async (request: APIRequestContext, eventSlug: string) => {
    const { config } = await adminGet(request);
    return adminSave(request, {
      attractMode: config.attractMode,
      allowPhoneNumberOverride: config.allowPhoneNumberOverride,
      eventDisplayName: config.eventDisplayName,
      sipPhoneAddress: config.sipPhoneAddress,
      languages: config.languages,
      eventSlug,
    });
  };

  test.use({ httpCredentials: { username: "demo", password: "demo" } });

  test("picking an event and applying it restarts the booth into it, and the banner goes", async ({ page, request }) => {
    await page.goto("/admin");
    await expect(page.locator("#sampleBanner")).toBeVisible();
    await expect(page.locator("#eventSlug option")).toHaveText([
      "Select an event…",
      "Morning Brew (morning-brew)",
      "Paused Cafe (paused-cafe) (paused)",
      "SIGNAL Bar (signal-bar)",
      "Smoothie Lab (smoothie-lab)",
    ]);

    await page.locator("#eventSlug").selectOption("morning-brew");
    // The live menu is previewed before anything is applied.
    await expect(page.locator("#eventPreview")).toContainText("Matcha Latte");
    await expect(page.locator("#eventPreview")).toContainText("Oat milk, Soy milk, Extra shot");
    await expect(page.locator("#menuNotice")).toContainText("Not applied yet");
    await expect(page.locator("#eventSummary")).toContainText(ITEM); // the booth still runs the sample menu
    await page.locator("#applyBtn").click();
    await expect(page.locator("#statusMsg")).toHaveText("Saved — restarting server to apply changes…");

    // The page reloads itself once the server is back, with the event applied.
    await expect(page.locator("#sampleBanner")).toBeHidden({ timeout: 45_000 });
    await expect(page.locator("#eventSlug")).toHaveValue("morning-brew");
    const summary = page.locator("#eventSummary");
    await expect(summary).toContainText("Morning Brew (morning-brew)");
    await expect(summary).toContainText("barista");
    for (const item of ["Espresso", "Cortado", "Flat White", "Cold Brew", "Matcha Latte"]) await expect(summary).toContainText(item);
    await expect(summary).toContainText("Oat milk, Soy milk, Extra shot");
    await expect(page.locator("#lastSynced")).toContainText("Last synced from Mixologist:");
    await expect(page.locator("#refreshBtn")).toBeEnabled();
    // The display name was not filled in from the event's title.
    await expect(page.locator("#eventDisplayName")).toHaveValue("");

    // Orders now go to Mixologist (the fake numbers them from 101), and only the event's menu is accepted.
    const order = (data: object) => request.post("/api/beans/order", { data });
    expect((await order({ item: ITEM, modifiers: [MILK] })).status()).toBe(400); // the sample's milk is not this event's
    expect((await order({ item: "Irish Lovers", modifiers: [] })).status()).toBe(400);
    const unknownModifier = await order({ item: "Espresso", modifiers: ["Almond milk"] });
    expect(unknownModifier.status()).toBe(400);
    expect((await unknownModifier.json()).error).toContain("Oat milk, Soy milk, Extra shot");
    const placed = await (await order({ item: "Espresso", modifiers: ["Oat milk"] })).json();
    expect(placed.orderNumber).toBeGreaterThanOrEqual(101);
  });

  test("Refresh from Mixologist rewrites the snapshot from the event as it is now", async ({ page, request }) => {
    const before = (await adminGet(request)).config;
    expect(before.modifiers).toEqual(["Oat milk", "Soy milk", "Extra shot"]);
    await control(request, { edit: { slug: "morning-brew", modifiers: ["Oat milk", "Almond milk"] } });

    await page.goto("/admin");
    await page.locator("#refreshBtn").click();
    await expect(page.locator("#statusMsg")).toHaveText("Refreshed — restarting server to apply changes…");

    await expect(page.locator("#eventSummary")).toContainText("Oat milk, Almond milk", { timeout: 45_000 });
    const after = (await adminGet(request)).config;
    expect(after.modifiers).toEqual(["Oat milk", "Almond milk"]);
    expect(Date.parse(after.mixologistSyncedAt)).toBeGreaterThan(Date.parse(before.mixologistSyncedAt));
    expect(after.sampleMode).toBe(false);
    await expect(page.locator("#sampleBanner")).toBeHidden();
  });

  test("a refresh that fails shows the error and keeps the saved event: no fallback to sample mode", async ({ page, request }) => {
    const before = (await adminGet(request)).config;
    await control(request, { down: true });

    await page.goto("/admin");
    await expect(page.locator("#mixologistError")).toContainText("Mixologist is not available");
    await expect(page.locator("#eventSlug")).toHaveValue("morning-brew"); // still selectable, though Mixologist is down
    await page.locator("#refreshBtn").click();
    await expect(page.locator("#mixologistError")).toContainText("The saved event and menu are unchanged.");
    await expect(page.locator("#statusMsg")).toHaveText("");

    const after = (await adminGet(request)).config;
    expect(after).toEqual(before);
    expect(after.sampleMode).toBe(false);
    await expect(page.locator("#sampleBanner")).toBeHidden();
    await expect(page.locator("#eventSummary")).toContainText("Oat milk, Almond milk");

    // Picking another event while Mixologist is down fails too, and saves nothing.
    const res = await saveEvent(request, "signal-bar");
    expect(res.status()).toBe(400);
    expect((await res.json()).errors.eventSlug).toContain("Mixologist is not available");
    expect((await adminGet(request)).config).toEqual(before);
  });

  test("a refresh for an event that is gone says so and keeps the saved event", async ({ request }) => {
    const before = (await adminGet(request)).config;
    await control(request, { hide: ["morning-brew"] });

    const res = await request.post("/api/admin/mixologist/refresh", { headers: { Authorization: ADMIN_AUTH } });
    expect(res.status()).toBe(404);
    expect((await res.json()).error).toContain("not available any more");
    expect((await adminGet(request)).config).toEqual(before);

    // Selecting an event that does not exist is refused the same way.
    const missing = await saveEvent(request, "no-such-event");
    expect(missing.status()).toBe(400);
    expect((await missing.json()).errors.eventSlug).toContain("not available any more");
  });

  test("Use mock data runs the sample menu over the saved event, keeps the event, and switching it off restores it", async ({ page, request }) => {
    const saved = (await adminGet(request)).config;
    expect(saved).toMatchObject({ sampleMode: false, eventSlug: "morning-brew", useMockData: false });
    await expect(async () => {
      await page.goto("/admin");
      await expect(page.locator("#useMockData")).toBeAttached();
    }).toPass();
    await expect(page.locator("#sampleBanner")).toBeHidden();

    // On: apply restarts the booth into sample mode.
    await page.locator("label.switch:has(#useMockData)").click();
    await expect(page.locator("#eventSlug")).toBeDisabled();
    await expect(page.locator("#refreshBtn")).toBeDisabled();
    await expect(page.locator("#eventPreview")).toContainText("using mock data");
    await page.locator("#applyBtn").click();
    await expect(page.locator("#sampleBanner")).toBeVisible({ timeout: 45_000 });
    await expect(page.locator("#sampleReason")).toContainText("Mock data is switched on");
    await expect(page.locator("#useMockData")).toBeChecked();
    await expect(page.locator("#eventSlug")).toHaveValue("morning-brew"); // the saved event is kept and shown
    await expect(page.locator("#eventSlug")).toBeDisabled();
    await expect(page.locator("#refreshBtn")).toBeDisabled();

    const now = (await adminGet(request)).config;
    expect(now).toMatchObject({ sampleMode: true, useMockData: true, mode: "barista", eventSlug: "" });
    expect(now.savedEvent).toMatchObject({ slug: "morning-brew", modifiers: saved.modifiers, syncedAt: saved.mixologistSyncedAt });
    await expect.poll(() => brandText(request)).toBe("Twilio Cafe");

    // The sample menu is in force: orders are numbered in memory, and the event's items are refused.
    const order = (data: object) => request.post("/api/beans/order", { data });
    expect((await order({ item: "Cortado", modifiers: [] })).status()).toBe(400);
    expect(await (await order({ item: ITEM, modifiers: [MILK] })).json()).toEqual({ orderNumber: 1 });

    // Refresh is refused with a clear 409, and Mixologist is not needed to save.
    await control(request, { down: true });
    const refresh = await request.post("/api/admin/mixologist/refresh", { headers: { Authorization: ADMIN_AUTH } });
    expect(refresh.status()).toBe(409);
    expect((await refresh.json()).error).toContain("mock data");
    expect((await adminGet(request)).config.savedEvent.slug).toBe("morning-brew");

    // Off again (with Mixologist down): the saved event is back without a refetch.
    await page.goto("/admin");
    await page.locator("label.switch:has(#useMockData)").click();
    await expect(page.locator("#eventSlug")).toBeEnabled();
    await page.locator("#applyBtn").click();
    await expect(page.locator("#sampleBanner")).toBeHidden({ timeout: 45_000 });
    await expect(page.locator("#useMockData")).not.toBeChecked();
    await expect(page.locator("#eventSlug")).toHaveValue("morning-brew");
    const back = (await adminGet(request)).config;
    expect(back).toMatchObject({ sampleMode: false, useMockData: false, eventSlug: "morning-brew", modifiers: saved.modifiers });
    expect(back.mixologistSyncedAt).toBe(saved.mixologistSyncedAt);
  });

  // Waits for the booth to restart, by its start time (/health).
  const startedAt = async (request: APIRequestContext) => {
    try {
      return ((await (await request.get("/health")).json()) as { startedAt: string }).startedAt;
    } catch {
      return null; // restarting
    }
  };
  const restartedSince = (request: APIRequestContext, before: string | null) =>
    expect.poll(async () => { const now = await startedAt(request); return now !== null && now !== before; }, { timeout: 45_000 }).toBe(true);

  test("the live menu is previewed on page load and follows the dropdown, without applying anything", async ({ page, request }) => {
    const before = (await adminGet(request)).config;
    await page.goto("/admin");

    await expect(page.locator("#eventSlug")).toHaveValue("morning-brew");
    const preview = page.locator("#eventPreview");
    await expect(preview).toContainText("Morning Brew (morning-brew)");
    for (const item of ["Espresso", "Cortado", "Flat White", "Cold Brew", "Matcha Latte"]) await expect(preview).toContainText(item);
    await expect(preview).toContainText("Ceremonial matcha with steamed milk");
    await expect(preview).toContainText("Oat milk, Soy milk, Extra shot");

    await page.locator("#eventSlug").selectOption("signal-bar");
    await expect(preview).toContainText("SIGNAL Bar (signal-bar)");
    await expect(preview).toContainText("Shakerato Lovers");
    await expect(preview).toContainText("none");
    await expect(page.locator("#menuNotice")).toContainText("Not applied yet");
    // What the booth runs is still the saved event.
    await expect(page.locator("#eventSummary")).toContainText("Morning Brew (morning-brew)");

    await page.locator("#eventSlug").selectOption("smoothie-lab");
    await expect(preview).toContainText("Calma");

    expect((await adminGet(request)).config).toEqual(before); // reading it changed nothing
  });

  test("a menu that changed in Mixologist is flagged on load until it is refreshed", async ({ page, request }) => {
    // Start from a snapshot that matches Mixologist: refresh it.
    await page.goto("/admin");
    let before = await startedAt(request);
    await page.locator("#refreshBtn").click();
    await expect(page.locator("#statusMsg")).toHaveText("Refreshed — restarting server to apply changes…");
    await restartedSince(request, before);
    await page.goto("/admin");
    await expect(page.locator("#menuNotice")).toHaveText("Up to date with Mixologist.");
    await expect(page.locator("#refreshBtn")).not.toHaveClass(/needs-refresh/);

    // Someone edits the event in Mixologist.
    const live = await (await request.get("/demo/mixologist/api/event/morning-brew", {
      headers: { Authorization: "Basic " + Buffer.from("demo:demo").toString("base64") },
    })).json();
    await control(request, {
      edit: {
        slug: "morning-brew",
        modifiers: ["Oat milk"],
        items: live.items.map((i: { description: string }, n: number) => (n === 0 ? { ...i, description: "A double shot, now in a bigger cup" } : i)),
      },
    });

    // Reloading shows the live menu and the notice, but applies nothing.
    await page.goto("/admin");
    await expect(page.locator("#menuNotice")).toHaveText("The menu changed in Mixologist since the last sync. Click refresh to apply it.");
    await expect(page.locator("#refreshBtn")).toHaveClass(/needs-refresh/);
    await expect(page.locator("#eventPreview")).toContainText("A double shot, now in a bigger cup");
    await expect(page.locator("#eventPreview")).not.toContainText("Soy milk");
    await expect(page.locator("#eventSummary")).toContainText("Soy milk"); // still running the old menu
    await expect(page.locator("#eventSummary")).not.toContainText("A double shot");
    expect((await adminGet(request)).config.modifiers).toEqual(["Oat milk", "Soy milk", "Extra shot"]);

    // The refresh button pulls it in, and the notice goes.
    before = await startedAt(request);
    await page.locator("#refreshBtn").click();
    await restartedSince(request, before);
    await page.goto("/admin");
    await expect(page.locator("#menuNotice")).toHaveText("Up to date with Mixologist.");
    await expect(page.locator("#refreshBtn")).not.toHaveClass(/needs-refresh/);
    await expect(page.locator("#eventSummary")).toContainText("A double shot, now in a bigger cup");
    expect((await adminGet(request)).config.savedEvent.modifiers).toEqual(["Oat milk"]);
  });

  test("with mock data on, the sample menu is the running menu and there is no preview", async ({ page, request }) => {
    const { config } = await adminGet(request);
    const res = await adminSave(request, { ...config, eventSlug: config.savedEvent.slug, useMockData: true });
    expect(res.ok()).toBe(true);
    await expect(async () => {
      await page.goto("/admin");
      await expect(page.locator("#sampleReason")).toContainText("Mock data is switched on");
    }).toPass({ timeout: 45_000 });

    await expect(page.locator("#eventSummary")).toContainText("Sample menu (mock data)");
    await expect(page.locator("#eventSummary")).toContainText(ITEM);
    await expect(page.locator("#eventSlug")).toBeDisabled();
    await expect(page.locator("#menuNotice")).toHaveText("");
    await expect(page.locator("#refreshBtn")).not.toHaveClass(/needs-refresh/);

    // Back to the event for the tests after this one.
    await page.locator("label.switch:has(#useMockData)").click();
    await page.locator("#applyBtn").click();
    await expect(page.locator("#sampleBanner")).toBeHidden({ timeout: 45_000 });
  });

  test("the event list API reports each event's mode and counts, paused ones included", async ({ request }) => {
    const res = await request.get("/api/admin/mixologist/events", { headers: { Authorization: ADMIN_AUTH } });
    expect(res.status()).toBe(200);
    const json = await res.json();
    const { configured, events } = json;
    expect(configured).toBe(true);
    const bySlug = (slug: string) => events.find((e: { slug: string }) => e.slug === slug);
    expect(bySlug("paused-cafe")).toMatchObject({ title: "Paused Cafe", state: "CLOSED", mode: "barista", itemCount: 2, modifierCount: 1, modifiers: ["Oat milk"] });
    expect(bySlug("paused-cafe").items.map((i: { title: string }) => i.title)).toEqual(["Americano", "Iced Latte"]);
    expect(bySlug("signal-bar")).toMatchObject({ title: "SIGNAL Bar", state: "OPEN", mode: "cocktail", itemCount: 3, modifierCount: 0, modifiers: [] });
    expect(bySlug("signal-bar").items[0]).toEqual({ title: "Irish Lovers", shortTitle: "Irish", description: expect.stringContaining("Jameson") });
    // The saved event, and whether its snapshot still matches the live menu.
    expect(json.saved).toMatchObject({ slug: "morning-brew" });
    expect(["up_to_date", "changed"]).toContain(json.saved.status);

    await control(request, { down: true });
    const down = await request.get("/api/admin/mixologist/events", { headers: { Authorization: ADMIN_AUTH } });
    expect(down.status()).toBe(502);
    expect((await down.json()).error).toContain("Mixologist is not available");
  });

  test("the persona follows the event's mode: smoothie, cocktail, and a paused event", async ({ page, request }) => {
    const personas: [slug: string, venue: string, role: string, menuItem: string][] = [
      ["smoothie-lab", "Smoothie Bar", "Smoothie Bartender", "Calma"],
      ["signal-bar", "Cocktail Bar", "Mixologist", "Irish Lovers"],
      ["paused-cafe", "Twilio Cafe", "Barista", "Americano"], // CLOSED = paused, still selectable
    ];
    for (const [slug, venue, role, menuItem] of personas) {
      const res = await saveEvent(request, slug);
      expect(res.ok(), slug).toBe(true);
      await expect.poll(() => brandText(request), { timeout: 45_000 }).toBe(venue);

      await page.goto("/start");
      await expect(page.locator(".identity-role")).toContainText(role);
      await expect(page.locator(".card.optional .card-desc")).toContainText(menuItem);
    }
    const { config } = await adminGet(request);
    expect(config).toMatchObject({ eventSlug: "paused-cafe", sampleMode: false, mode: "barista", modifiers: ["Oat milk"] });
  });

  test("enabled languages decide whether the switch shows, and which one is the default", async ({ page, request }) => {
    const get = async () => (await request.get("/api/admin/config", { headers: { Authorization: ADMIN_AUTH } })).json();
    const save = async (languages: string[]) => {
      const { config } = await get();
      const res = await request.post("/api/admin/config", { headers: { Authorization: ADMIN_AUTH }, data: { ...config, languages } });
      expect(res.ok()).toBe(true);
    };
    const startHtml = async () => {
      try {
        return await (await request.get("/start")).text();
      } catch {
        return ""; // server is restarting
      }
    };
    const { config: original } = await get();
    expect(original.languages).toEqual(["en", "de", "es", "fr"]);

    try {
      // German first: it is the default, and the switch lists it first.
      await save(["de", "en"]);
      await expect.poll(async () => /<html lang="de">/.test(await startHtml()), { timeout: 30_000 }).toBe(true);
      await page.goto("/start");
      await expect(page.locator("#startBtn")).toHaveText("Zum Starten tippen");
      await expect(page.locator(".lang-switch option")).toHaveText(["🇩🇪 Deutsch", "🇺🇸 English"]);
      await page.goto("/start?lang=fr"); // not enabled any more
      await expect(page.locator("html")).toHaveAttribute("lang", "de");

      // A single language: no switch at all.
      await save(["en"]);
      await expect.poll(async () => /<html lang="en">/.test(await startHtml()), { timeout: 30_000 }).toBe(true);
      await page.goto("/start?lang=de");
      await expect(page.locator("html")).toHaveAttribute("lang", "en");
      await expect(page.locator(".lang-switch")).toHaveCount(0);
      await expect(page.locator("#startBtn")).toHaveText("Tap to Start");
    } finally {
      await save(original.languages);
      await expect.poll(async () => (await startHtml()).includes('class="lang-switch"'), { timeout: 30_000 }).toBe(true);
    }
  });
});
