import { expect, test, type Page } from "@playwright/test";
import { SAMPLE_ITEMS, SAMPLE_MODIFIERS } from "../sampleMode.ts";

// The app project's server has no stored event (sample mode) and a Mixologist
// that nothing listens on, so the /admin page tests mock the admin API. The
// real event flows (pick, apply, refresh, failures) run against the fake
// Mixologist in e2e/demo.spec.ts.

const AUTH_HEADER = "Basic " + Buffer.from("e2e-user:e2e-pass").toString("base64");

const MOCK_SIP_ADDRESSES = ["+15550005678", "sip:booth2@example.com"];

const MOCK_SUPPORTED_LANGUAGES = [
  { code: "en", name: "English" },
  { code: "de", name: "Deutsch" },
  { code: "es", name: "Español" },
  { code: "fr", name: "Français" },
];

const BASE_CONFIG = {
  attractMode: false,
  allowPhoneNumberOverride: true,
  eventDisplayName: "",
  sipPhoneAddress: MOCK_SIP_ADDRESSES[0],
  languages: ["en", "de"],
};

const EVENT_CONFIG = {
  ...BASE_CONFIG,
  sampleMode: false,
  eventSlug: "signal-berlin",
  eventTitle: "SIGNAL Berlin",
  mode: "cocktail",
  items: [
    { title: "Irish Lovers", shortTitle: "Irish", description: "Espresso, whiskey" },
    { title: "Blue Gin Lovers", shortTitle: "Blue Gin", description: "Espresso, gin" },
  ],
  modifiers: ["Extra shot"],
  mixologistSyncedAt: "2026-12-01T10:00:00.000Z",
  useMockData: false,
  savedEvent: {
    slug: "signal-berlin",
    title: "SIGNAL Berlin",
    syncedAt: "2026-12-01T10:00:00.000Z",
    mode: "cocktail",
    items: [
      { title: "Irish Lovers", shortTitle: "Irish", description: "Espresso, whiskey" },
      { title: "Blue Gin Lovers", shortTitle: "Blue Gin", description: "Espresso, gin" },
    ],
    modifiers: ["Extra shot"],
  },
};

const SAMPLE_CONFIG = {
  ...BASE_CONFIG,
  sampleMode: true,
  eventSlug: "",
  eventTitle: "",
  mode: "barista",
  items: SAMPLE_ITEMS,
  modifiers: SAMPLE_MODIFIERS,
  mixologistSyncedAt: "",
  useMockData: false,
  savedEvent: null,
};

// A saved event hidden behind "Use mock data": the booth runs the sample menu.
const MOCK_CONFIG = { ...SAMPLE_CONFIG, useMockData: true, savedEvent: EVENT_CONFIG.savedEvent };

const MOCK_EVENTS = [
  { slug: "signal-berlin", title: "SIGNAL Berlin", state: "OPEN", mode: "cocktail", itemCount: 2, modifierCount: 1, items: EVENT_CONFIG.items, modifiers: ["Extra shot"] },
  {
    slug: "morning-brew", title: "Morning Brew", state: "OPEN", mode: "barista", itemCount: 2, modifierCount: 1,
    items: [
      { title: "Cortado", shortTitle: "Cortado", description: "Espresso cut with warm milk" },
      { title: "Cold Brew", shortTitle: "Cold Brew", description: "Slow-steeped coffee" },
    ],
    modifiers: ["Oat milk"],
  },
  { slug: "paused-cafe", title: "Paused Cafe", state: "CLOSED", mode: "barista", itemCount: 1, modifierCount: 0, items: [{ title: "Americano", shortTitle: "", description: "" }], modifiers: [] },
];

test.describe("POST /api/admin/config validation (API-level, real server logic)", () => {
  test("rejects an invalid body with 400 and per-field error details", async ({ request }) => {
    const res = await request.post("/api/admin/config", {
      headers: { Authorization: AUTH_HEADER },
      data: {
        attractMode: true,
        allowPhoneNumberOverride: false,
        eventSlug: 42, // invalid
        useMockData: "yes", // invalid
        eventDisplayName: "<b>", // invalid
        languages: [], // invalid
      },
    });
    expect(res.status()).toBe(400);
    const body = await res.json();
    expect(body.success).toBe(false);
    expect(body.errors.eventSlug).toBe("Must be an event slug.");
    expect(body.errors.useMockData).toBe("Must be true or false.");
    expect(body.errors.eventDisplayName).toBe("Cannot contain < or > characters.");
    expect(body.errors.languages).toBe("Pick at least one language.");
    expect(body.errors.drinkType).toBeUndefined();
    expect(body.errors.menuItems).toBeUndefined();
  });

  test("accepts a fully valid body and does not report field errors", async ({ request }) => {
    // This server has fake Twilio credentials, so reading or writing the Sync
    // config document fails (502/500). We only assert the body gets *past*
    // validation: never a 400 with field errors.
    const res = await request.post("/api/admin/config", {
      headers: { Authorization: AUTH_HEADER },
      data: BASE_CONFIG,
    });
    expect(res.status()).not.toBe(400);
  });

  test("needs the admin login", async ({ request }) => {
    expect((await request.post("/api/admin/config", { data: BASE_CONFIG })).status()).toBe(401);
    expect((await request.get("/api/admin/mixologist/events")).status()).toBe(401);
    expect((await request.post("/api/admin/mixologist/refresh")).status()).toBe(401);
  });
});

test.describe("sample mode (real server, no event stored)", () => {
  test("rejects an item that is not on the sample menu and a milk that is not offered", async ({ request }) => {
    const unknownItem = await request.post("/api/beans/order", { data: { item: "Irish Lovers", modifiers: [] } });
    expect(unknownItem.status()).toBe(400);
    expect((await unknownItem.json()).error).toContain(SAMPLE_ITEMS[0].title);

    const unknownMilk = await request.post("/api/beans/order", { data: { item: SAMPLE_ITEMS[0].title, modifiers: ["Soy milk"] } });
    expect(unknownMilk.status()).toBe(400);
    expect((await unknownMilk.json()).error).toContain(SAMPLE_MODIFIERS[0]);
  });
});

test.describe("/admin page", () => {
  test.use({ httpCredentials: { username: "e2e-user", password: "e2e-pass" } });

  interface MockOptions {
    activeCalls?: number;
    config?: object;
    mixologistConfigured?: boolean;
    sampleModeReason?: string | null;
    events?: object[];
    eventsError?: string;
    // How the saved event compares with the live menu (default: up to date).
    savedStatus?: "up_to_date" | "changed" | "not_listed";
  }

  async function mockAdminApi(page: Page, options: MockOptions = {}) {
    const config = options.config ?? EVENT_CONFIG;
    const configured = options.mixologistConfigured ?? true;
    const sampleModeReason = options.sampleModeReason !== undefined
      ? options.sampleModeReason
      : (config as { sampleMode: boolean }).sampleMode ? "no_event_selected" : null;
    await page.route("**/api/admin/config", async (route) => {
      if (route.request().method() === "GET") {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            config,
            activeCalls: options.activeCalls ?? 0,
            sipPhoneAddresses: MOCK_SIP_ADDRESSES,
            supportedLanguages: MOCK_SUPPORTED_LANGUAGES,
            mixologist: { configured },
            sampleModeReason,
            sampleMenu: { items: SAMPLE_ITEMS, modifiers: SAMPLE_MODIFIERS },
          }),
        });
      } else {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ success: true, restarting: true }),
        });
      }
    });
    await page.route("**/api/admin/mixologist/events", async (route) => {
      if (options.eventsError) {
        await route.fulfill({ status: 502, contentType: "application/json", body: JSON.stringify({ success: false, kind: "unreachable", error: options.eventsError }) });
      } else {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify(configured
            ? {
              configured: true,
              events: options.events ?? MOCK_EVENTS,
              saved: (config as { savedEvent: { slug: string } | null }).savedEvent
                ? { slug: (config as { savedEvent: { slug: string } }).savedEvent.slug, status: options.savedStatus ?? "up_to_date" }
                : null,
            }
            : { configured: false, events: [] }),
        });
      }
    });
  }

  // Records what the page POSTs to /api/admin/config.
  async function captureSave(page: Page) {
    const saved = { payload: null as Record<string, unknown> | null };
    await page.route("**/api/admin/config", async (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      saved.payload = route.request().postDataJSON();
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ success: true, restarting: true }) });
    });
    return saved;
  }

  test("loads and populates the form from the current config", async ({ page }) => {
    await mockAdminApi(page);
    await page.goto("/admin");

    await expect(page.locator("#eventSlug")).toHaveValue("signal-berlin");
    await expect(page.locator("#sampleBanner")).toBeHidden();
    const summary = page.locator("#eventSummary");
    await expect(summary).toContainText("SIGNAL Berlin (signal-berlin)");
    await expect(summary).toContainText("cocktail");
    await expect(summary).toContainText("Irish Lovers");
    await expect(summary).toContainText("Blue Gin Lovers");
    await expect(summary).toContainText("Extra shot");
    await expect(page.locator("#lastSynced")).toContainText("Last synced from Mixologist:");
    await expect(page.locator("#allowPhoneNumberOverride")).toBeChecked();
    await expect(page.locator("#attractMode")).not.toBeChecked();
    await expect(page.locator("#sipPhoneAddress")).toHaveValue(MOCK_SIP_ADDRESSES[0]);
    // The old free-text fields are gone.
    for (const id of ["drinkType", "eventName", "menuItems"]) await expect(page.locator(`#${id}`)).toHaveCount(0);
  });

  test.describe("live menu preview", () => {
    test("shows the running menu and the live Mixologist menu apart, and says when they match", async ({ page }) => {
      await mockAdminApi(page);
      await page.goto("/admin");

      await expect(page.locator("#eventSummary")).toContainText("Irish Lovers");
      await expect(page.locator("#eventPreview")).toContainText("SIGNAL Berlin (signal-berlin)");
      await expect(page.locator("#eventPreview")).toContainText("Espresso, gin");
      await expect(page.locator("#eventPreview")).toContainText("Extra shot");
      await expect(page.locator("#menuNotice")).toHaveText("Up to date with Mixologist.");
      await expect(page.locator("#refreshBtn")).not.toHaveClass(/needs-refresh/);
      await expect(page.locator("#lastSynced")).toContainText("Last synced from Mixologist:");
    });

    test("the preview follows the dropdown", async ({ page }) => {
      await mockAdminApi(page);
      await page.goto("/admin");

      await page.locator("#eventSlug").selectOption("paused-cafe");
      await expect(page.locator("#eventPreview")).toContainText("Americano");
      await expect(page.locator("#eventPreview")).toContainText("none");
      await expect(page.locator("#menuNotice")).toContainText("Not applied yet");
      await expect(page.locator("#eventSummary")).toContainText("Irish Lovers"); // still what the booth runs

      await page.locator("#eventSlug").selectOption("signal-berlin");
      await expect(page.locator("#menuNotice")).toHaveText("Up to date with Mixologist.");
    });

    test("tells when the menu changed in Mixologist, and cues the refresh button", async ({ page }) => {
      await mockAdminApi(page, { savedStatus: "changed" });
      await page.goto("/admin");

      await expect(page.locator("#menuNotice")).toContainText("The menu changed in Mixologist since the last sync. Click refresh to apply it.");
      await expect(page.locator("#refreshBtn")).toHaveClass(/needs-refresh/);
      await expect(page.locator("#refreshBtn")).toBeEnabled();
      // The notice is about the saved event only.
      await page.locator("#eventSlug").selectOption("morning-brew");
      await expect(page.locator("#refreshBtn")).not.toHaveClass(/needs-refresh/);
    });

    test("without a live list the saved snapshot is the running menu, and there is no preview", async ({ page }) => {
      await mockAdminApi(page, { eventsError: "Could not reach Mixologist." });
      await page.goto("/admin");

      await expect(page.locator("#mixologistError")).toContainText("Could not reach Mixologist.");
      await expect(page.locator("#eventSummary")).toContainText("SIGNAL Berlin (signal-berlin)");
      await expect(page.locator("#eventSummary")).toContainText("Irish Lovers");
      await expect(page.locator("#eventPreview")).toHaveText("");
      await expect(page.locator("#refreshBtn")).not.toHaveClass(/needs-refresh/);
    });

    test("mock data: the sample menu is the running menu and the picker is disabled", async ({ page }) => {
      await mockAdminApi(page, { config: MOCK_CONFIG, sampleModeReason: "mock_data_enabled" });
      await page.goto("/admin");

      await expect(page.locator("#eventSummary")).toContainText("Sample menu (mock data)");
      await expect(page.locator("#eventSummary")).toContainText(SAMPLE_ITEMS[0].title);
      await expect(page.locator("#eventSummary")).toContainText(SAMPLE_MODIFIERS[0]);
      await expect(page.locator("#eventSlug")).toBeDisabled();
      await expect(page.locator("#menuNotice")).toHaveText("");
    });
  });

  test("lists the events, marking a paused one", async ({ page }) => {
    await mockAdminApi(page);
    await page.goto("/admin");

    await expect(page.locator("#eventSlug option")).toHaveText([
      "SIGNAL Berlin (signal-berlin)",
      "Morning Brew (morning-brew)",
      "Paused Cafe (paused-cafe) (paused)",
    ]);
  });

  test("shows the sample-mode banner, and no event is selected", async ({ page }) => {
    await mockAdminApi(page, { config: SAMPLE_CONFIG });
    await page.goto("/admin");

    await expect(page.locator("#sampleBanner")).toBeVisible();
    await expect(page.locator("#sampleBanner")).toContainText("Sample mode: orders are not sent anywhere");
    await expect(page.locator("#sampleReason")).toHaveText("No event is selected.");
    await expect(page.locator("#eventSlug")).toHaveValue("");
    await expect(page.locator("#eventSummary")).toContainText("Sample menu");
    await expect(page.locator("#eventSummary")).toContainText(SAMPLE_ITEMS[0].title);
    await expect(page.locator("#eventSummary")).toContainText(SAMPLE_MODIFIERS[0]);
    await expect(page.locator("#refreshBtn")).toBeDisabled();
  });

  test("says so when Mixologist is not configured", async ({ page }) => {
    await mockAdminApi(page, { config: SAMPLE_CONFIG, mixologistConfigured: false, sampleModeReason: "mixologist_not_configured" });
    await page.goto("/admin");

    await expect(page.locator("#sampleBanner")).toBeVisible();
    await expect(page.locator("#sampleReason")).toContainText("Mixologist is not configured");
    await expect(page.locator("#eventSlug")).toBeDisabled();
    await expect(page.locator("#eventSlug option")).toHaveText(["Mixologist not configured"]);
    await expect(page.locator("#refreshBtn")).toBeDisabled();
  });

  test("says so when Mixologist has no events", async ({ page }) => {
    await mockAdminApi(page, { config: SAMPLE_CONFIG, events: [] });
    await page.goto("/admin");

    await expect(page.locator("#sampleReason")).toHaveText("Mixologist has no events available.");
  });

  test("keeps the saved event and its menu when the event list cannot be loaded", async ({ page }) => {
    await mockAdminApi(page, { eventsError: "Could not reach Mixologist." });
    const saved = await captureSave(page);
    await page.goto("/admin");

    await expect(page.locator("#mixologistError")).toContainText("Could not reach Mixologist.");
    await expect(page.locator("#sampleBanner")).toBeHidden();
    await expect(page.locator("#eventSlug")).toHaveValue("signal-berlin");
    await expect(page.locator("#eventSummary")).toContainText("Irish Lovers");

    await page.locator("#applyBtn").click();
    await expect(page.locator("#statusMsg")).toHaveClass(/success/);
    expect(saved.payload?.eventSlug).toBe("signal-berlin");
  });

  test("picking another event shows what will load, and applying sends only its slug", async ({ page }) => {
    await mockAdminApi(page);
    const saved = await captureSave(page);
    await page.goto("/admin");

    await page.locator("#eventSlug").selectOption("morning-brew");
    // The live menu of the picked event is previewed; the running menu stays the saved one.
    await expect(page.locator("#eventPreview")).toContainText("Morning Brew (morning-brew)");
    await expect(page.locator("#eventPreview")).toContainText("Cortado");
    await expect(page.locator("#eventPreview")).toContainText("Espresso cut with warm milk");
    await expect(page.locator("#eventPreview")).toContainText("Oat milk");
    await expect(page.locator("#menuNotice")).toContainText("Not applied yet");
    await expect(page.locator("#eventSummary")).toContainText("Irish Lovers");

    await page.locator("#applyBtn").click();
    await expect(page.locator("#statusMsg")).toHaveClass(/success/);
    expect(saved.payload?.eventSlug).toBe("morning-brew");
    for (const key of ["mode", "items", "modifiers", "menuItems", "drinkType", "eventName", "eventTitle"]) {
      expect(saved.payload, key).not.toHaveProperty(key);
    }
  });

  test("shows the server's error for an event it could not load", async ({ page }) => {
    await mockAdminApi(page);
    await page.route("**/api/admin/config", async (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      await route.fulfill({
        status: 400,
        contentType: "application/json",
        body: JSON.stringify({ success: false, errors: { eventSlug: "Mixologist does not know that event, or it is not available any more." } }),
      });
    });
    await page.goto("/admin");

    await page.locator("#eventSlug").selectOption("morning-brew");
    await page.locator("#applyBtn").click();
    await expect(page.locator("#eventSlugError")).toContainText("does not know that event");
    await expect(page.locator("#statusMsg")).toHaveClass(/error/);
  });

  test("Refresh from Mixologist restarts the server into the new snapshot", async ({ page }) => {
    await mockAdminApi(page);
    await page.route("**/api/admin/mixologist/refresh", (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ success: true, restarting: true }) }));
    await page.goto("/admin");

    await page.locator("#refreshBtn").click();
    await expect(page.locator("#statusMsg")).toHaveText("Refreshed — restarting server to apply changes…");
    await expect(page.locator("#statusMsg")).toHaveClass(/success/);
  });

  test("a failed refresh shows the error and keeps the saved event (no sample mode)", async ({ page }) => {
    await mockAdminApi(page);
    await page.route("**/api/admin/mixologist/refresh", (route) =>
      route.fulfill({ status: 502, contentType: "application/json", body: JSON.stringify({ success: false, kind: "unreachable", error: "Could not reach Mixologist." }) }));
    await page.goto("/admin");

    await page.locator("#refreshBtn").click();
    await expect(page.locator("#mixologistError")).toContainText("Could not reach Mixologist.");
    await expect(page.locator("#mixologistError")).toContainText("unchanged");
    await expect(page.locator("#sampleBanner")).toBeHidden();
    await expect(page.locator("#eventSlug")).toHaveValue("signal-berlin");
    await expect(page.locator("#eventSummary")).toContainText("Irish Lovers");
    await expect(page.locator("#refreshBtn")).toBeEnabled();
  });

  test.describe("Use mock data", () => {
    test("is off by default, and switching it on disables the picker and refresh and says so", async ({ page }) => {
      await mockAdminApi(page);
      await page.goto("/admin");

      await expect(page.locator("#useMockData")).not.toBeChecked();
      await expect(page.locator("#eventSlug")).toBeEnabled();
      await expect(page.locator("#refreshBtn")).toBeEnabled();

      await page.locator("label.switch:has(#useMockData)").click();
      await expect(page.locator("#eventSlug")).toBeDisabled();
      await expect(page.locator("#refreshBtn")).toBeDisabled();
      await expect(page.locator("#eventPreview")).toContainText("using mock data");

      await page.locator("label.switch:has(#useMockData)").click();
      await expect(page.locator("#eventSlug")).toBeEnabled();
      await expect(page.locator("#refreshBtn")).toBeEnabled();
      await expect(page.locator("#eventSummary")).toContainText("Irish Lovers");
    });

    test("is saved with the other settings", async ({ page }) => {
      await mockAdminApi(page);
      const saved = await captureSave(page);
      await page.goto("/admin");

      await page.locator("label.switch:has(#useMockData)").click();
      await page.locator("#applyBtn").click();
      await expect(page.locator("#statusMsg")).toHaveClass(/success/);
      expect(saved.payload?.useMockData).toBe(true);
    });

    test("when saved: banner says why, the saved event stays selected, picker and refresh are off", async ({ page }) => {
      await mockAdminApi(page, { config: MOCK_CONFIG, sampleModeReason: "mock_data_enabled" });
      await page.goto("/admin");

      await expect(page.locator("#useMockData")).toBeChecked();
      await expect(page.locator("#sampleBanner")).toContainText("Sample mode: orders are not sent anywhere");
      await expect(page.locator("#sampleReason")).toContainText("Mock data is switched on");
      await expect(page.locator("#eventSlug")).toHaveValue("signal-berlin");
      await expect(page.locator("#eventSlug")).toBeDisabled();
      await expect(page.locator("#refreshBtn")).toBeDisabled();
      await expect(page.locator("#eventPreview")).toContainText("using mock data");

      // Switching it off shows the saved event again, no refetch needed.
      await page.locator("label.switch:has(#useMockData)").click();
      await expect(page.locator("#eventSummary")).toContainText("SIGNAL Berlin (signal-berlin)");
      await expect(page.locator("#eventSummary")).toContainText("Extra shot");
      await expect(page.locator("#eventSlug")).toBeEnabled();
    });

    test("can be switched on while Mixologist is not configured or unreachable", async ({ page }) => {
      await mockAdminApi(page, { config: SAMPLE_CONFIG, mixologistConfigured: false, sampleModeReason: "mixologist_not_configured" });
      const saved = await captureSave(page);
      await page.goto("/admin");
      await expect(page.locator("#useMockData")).toBeEnabled();
      await page.locator("label.switch:has(#useMockData)").click();
      await page.locator("#applyBtn").click();
      await expect(page.locator("#statusMsg")).toHaveClass(/success/);
      expect(saved.payload?.useMockData).toBe(true);

      const down = await page.context().newPage();
      await mockAdminApi(down, { eventsError: "Could not reach Mixologist." });
      await down.goto("/admin");
      await expect(down.locator("#mixologistError")).toContainText("Could not reach Mixologist.");
      await expect(down.locator("#useMockData")).toBeEnabled();
      await down.locator("label.switch:has(#useMockData)").click();
      await expect(down.locator("#eventPreview")).toContainText("using mock data");
    });
  });

  test("populates the SIP address select with every configured candidate", async ({ page }) => {
    await mockAdminApi(page);
    await page.goto("/admin");

    const options = page.locator("#sipPhoneAddress option");
    await expect(options).toHaveCount(MOCK_SIP_ADDRESSES.length);
    for (const [i, addr] of MOCK_SIP_ADDRESSES.entries()) {
      await expect(options.nth(i)).toHaveAttribute("value", addr);
    }
  });

  test("saves the selected SIP address", async ({ page }) => {
    await mockAdminApi(page);
    const saved = await captureSave(page);

    await page.goto("/admin");
    await page.locator("#sipPhoneAddress").selectOption(MOCK_SIP_ADDRESSES[1]);
    await page.locator("#applyBtn").click();
    await expect(page.locator("#statusMsg")).toHaveClass(/success/);
    expect(saved.payload?.sipPhoneAddress).toBe(MOCK_SIP_ADDRESSES[1]);
  });

  test("the event display name stays its own field, and is validated", async ({ page }) => {
    await mockAdminApi(page);
    await page.goto("/admin");

    await expect(page.locator("#eventDisplayName")).toHaveValue("");
    await page.locator("#eventDisplayName").fill("<b>");
    await expect(page.locator("#eventDisplayNameError")).toHaveText("Cannot contain < or > characters.");
    await expect(page.locator("#applyBtn")).toBeDisabled();

    await page.locator("#eventDisplayName").fill("SIGNAL Berlin 2026");
    await expect(page.locator("#eventDisplayNameError")).toHaveText("");
    await expect(page.locator("#applyBtn")).toBeEnabled();
  });

  test("shows a restarting message after a successful save", async ({ page }) => {
    await mockAdminApi(page);
    await page.goto("/admin");

    await page.locator("#applyBtn").click();
    await expect(page.locator("#statusMsg")).toHaveText("Saved — restarting server to apply changes…");
    await expect(page.locator("#statusMsg")).toHaveClass(/success/);
  });

  test("shows the active-calls badge when calls are in progress", async ({ page }) => {
    await mockAdminApi(page, { activeCalls: 3 });
    await page.goto("/admin");

    await expect(page.locator("#activeCallsBadge")).toBeVisible();
    await expect(page.locator("#activeCallsBadge")).toContainText("3 calls in progress");
  });

  test.describe("languages", () => {
    test("lists every supported language, with the enabled ones checked and the first as default", async ({ page }) => {
      await mockAdminApi(page);
      await page.goto("/admin");

      await expect(page.locator("#lang-en")).toBeChecked();
      await expect(page.locator("#lang-de")).toBeChecked();
      await expect(page.locator("#lang-es")).not.toBeChecked();
      await expect(page.locator("#lang-fr")).not.toBeChecked();
      await expect(page.locator("#defaultLanguage")).toHaveValue("en");
      await expect(page.locator("#defaultLanguage option")).toHaveText(["English", "Deutsch"]);
    });

    test("only enabled languages can be the default", async ({ page }) => {
      await mockAdminApi(page);
      await page.goto("/admin");

      await page.locator("#lang-es").check();
      await expect(page.locator("#defaultLanguage option")).toHaveText(["English", "Deutsch", "Español"]);

      // Dropping the current default moves it to the first language still enabled.
      await page.locator("#lang-en").uncheck();
      await expect(page.locator("#defaultLanguage option")).toHaveText(["Deutsch", "Español"]);
      await expect(page.locator("#defaultLanguage")).toHaveValue("de");
    });

    test("shows an error and disables Apply when no language is enabled", async ({ page }) => {
      await mockAdminApi(page);
      await page.goto("/admin");

      await page.locator("#lang-en").uncheck();
      await page.locator("#lang-de").uncheck();
      await expect(page.locator("#languagesError")).toHaveText("Pick at least one language.");
      await expect(page.locator("#applyBtn")).toBeDisabled();

      await page.locator("#lang-fr").check();
      await expect(page.locator("#languagesError")).toHaveText("");
      await expect(page.locator("#applyBtn")).toBeEnabled();
    });

    test("saves the enabled languages with the chosen default first", async ({ page }) => {
      await mockAdminApi(page);
      let savedPayload = null as Record<string, unknown> | null;
      await page.route("**/api/admin/config", async (route) => {
        if (route.request().method() !== "POST") return route.fallback();
        savedPayload = route.request().postDataJSON();
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ success: true, restarting: true }),
        });
      });
      await page.goto("/admin");

      await page.locator("#lang-es").check();
      await page.locator("#defaultLanguage").selectOption("de");
      await page.locator("#applyBtn").click();
      await expect(page.locator("#statusMsg")).toHaveClass(/success/);
      expect(savedPayload?.languages).toEqual(["de", "en", "es"]);
    });
  });
});
