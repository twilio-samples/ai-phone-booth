import { expect, test } from "@playwright/test";

const AUTH_HEADER = "Basic " + Buffer.from("e2e-user:e2e-pass").toString("base64");

const MOCK_SIP_ADDRESSES = ["+15550005678", "sip:booth2@example.com"];

const MOCK_SUPPORTED_LANGUAGES = [
  { code: "en", name: "English" },
  { code: "de", name: "Deutsch" },
  { code: "es", name: "Español" },
  { code: "fr", name: "Français" },
];

const MOCK_CONFIG = {
  attractMode: false,
  allowPhoneNumberOverride: true,
  drinkType: "drinks",
  eventName: "e2e-test",
  eventDisplayName: "",
  menuItems: "Irish Lovers(Espresso, Whiskey),Shakerato Lovers,Blue Gin Lovers",
  sipPhoneAddress: MOCK_SIP_ADDRESSES[0],
  languages: ["en", "de"],
};

test.describe("POST /api/admin/config validation (API-level, real server logic)", () => {
  test("rejects an invalid body with 400 and per-field error details", async ({ request }) => {
    const res = await request.post("/api/admin/config", {
      headers: { Authorization: AUTH_HEADER },
      data: {
        attractMode: true,
        allowPhoneNumberOverride: false,
        drinkType: "tea", // invalid
        eventName: "Not Valid!", // invalid
        eventDisplayName: "",
        menuItems: "", // invalid
        languages: [], // invalid
      },
    });
    expect(res.status()).toBe(400);
    const body = await res.json();
    expect(body.success).toBe(false);
    expect(body.errors.drinkType).toContain("coffee");
    expect(body.errors.eventName).toContain("lowercase");
    expect(body.errors.menuItems).toBe("Menu items cannot be empty.");
    expect(body.errors.languages).toBe("Pick at least one language.");
  });

  test("accepts a fully valid body and does not report field errors", async ({ request }) => {
    // NB: this intentionally uses a body identical to what's already stored
    // so a real write is harmless if it goes through — but we still don't
    // want to depend on that succeeding, so we only assert it gets *past*
    // validation (never a 400/validation-error shape). A 500 here (from the
    // fake Twilio credentials failing to write to Sync) is acceptable.
    const res = await request.post("/api/admin/config", {
      headers: { Authorization: AUTH_HEADER },
      data: MOCK_CONFIG,
    });
    expect(res.status()).not.toBe(400);
  });
});

test.describe("/admin page", () => {
  test.use({ httpCredentials: { username: "e2e-user", password: "e2e-pass" } });

  async function mockAdminConfigApi(page: import("@playwright/test").Page, activeCalls = 0) {
    await page.route("**/api/admin/config", async (route) => {
      if (route.request().method() === "GET") {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ config: MOCK_CONFIG, activeCalls, sipPhoneAddresses: MOCK_SIP_ADDRESSES, supportedLanguages: MOCK_SUPPORTED_LANGUAGES }),
        });
      } else {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ success: true, restarting: true }),
        });
      }
    });
  }

  test("loads and populates the form from the current config", async ({ page }) => {
    await mockAdminConfigApi(page);
    await page.goto("/admin");

    await expect(page.locator("#drinkType")).toHaveValue("drinks");
    await expect(page.locator("#eventName")).toHaveValue("e2e-test");
    await expect(page.locator("#menuItems")).toHaveValue(MOCK_CONFIG.menuItems);
    await expect(page.locator("#allowPhoneNumberOverride")).toBeChecked();
    await expect(page.locator("#attractMode")).not.toBeChecked();
    await expect(page.locator("#sipPhoneAddress")).toHaveValue(MOCK_SIP_ADDRESSES[0]);
  });

  test("populates the SIP address select with every configured candidate", async ({ page }) => {
    await mockAdminConfigApi(page);
    await page.goto("/admin");

    const options = page.locator("#sipPhoneAddress option");
    await expect(options).toHaveCount(MOCK_SIP_ADDRESSES.length);
    for (const [i, addr] of MOCK_SIP_ADDRESSES.entries()) {
      await expect(options.nth(i)).toHaveAttribute("value", addr);
    }
  });

  test("saves the selected SIP address", async ({ page }) => {
    await mockAdminConfigApi(page);
    // Assigned inside the route callback below; the cast stops TS narrowing it to `null`.
    let savedPayload = null as Record<string, unknown> | null;
    await page.route("**/api/admin/config", async (route) => {
      if (route.request().method() === "POST") {
        savedPayload = route.request().postDataJSON();
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ success: true, restarting: true }),
        });
      } else {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ config: MOCK_CONFIG, activeCalls: 0, sipPhoneAddresses: MOCK_SIP_ADDRESSES, supportedLanguages: MOCK_SUPPORTED_LANGUAGES }),
        });
      }
    });

    await page.goto("/admin");
    await page.locator("#sipPhoneAddress").selectOption(MOCK_SIP_ADDRESSES[1]);
    await page.locator("#applyBtn").click();
    await expect(page.locator("#statusMsg")).toHaveClass(/success/);
    expect(savedPayload?.sipPhoneAddress).toBe(MOCK_SIP_ADDRESSES[1]);
  });

  test("shows an inline error and disables Apply for an invalid event name", async ({ page }) => {
    await mockAdminConfigApi(page);
    await page.goto("/admin");

    await page.locator("#eventName").fill("Not Valid!");
    await expect(page.locator("#eventNameError")).toHaveText(
      "Must be lowercase letters, numbers, and hyphens only (e.g. wearedevs).",
    );
    await expect(page.locator("#applyBtn")).toBeDisabled();
  });

  test("clears the error and re-enables Apply once the event name is fixed", async ({ page }) => {
    await mockAdminConfigApi(page);
    await page.goto("/admin");

    await page.locator("#eventName").fill("Not Valid!");
    await expect(page.locator("#applyBtn")).toBeDisabled();

    await page.locator("#eventName").fill("valid-event");
    await expect(page.locator("#eventNameError")).toHaveText("");
    await expect(page.locator("#applyBtn")).toBeEnabled();
  });

  test("shows a restarting message after a successful save", async ({ page }) => {
    await mockAdminConfigApi(page);
    await page.goto("/admin");

    await page.locator("#applyBtn").click();
    await expect(page.locator("#statusMsg")).toHaveText("Saved — restarting server to apply changes…");
    await expect(page.locator("#statusMsg")).toHaveClass(/success/);
  });

  test("shows the active-calls badge when calls are in progress", async ({ page }) => {
    await mockAdminConfigApi(page, 3);
    await page.goto("/admin");

    await expect(page.locator("#activeCallsBadge")).toBeVisible();
    await expect(page.locator("#activeCallsBadge")).toContainText("3 calls in progress");
  });

  test.describe("languages", () => {
    test("lists every supported language, with the enabled ones checked and the first as default", async ({ page }) => {
      await mockAdminConfigApi(page);
      await page.goto("/admin");

      await expect(page.locator("#lang-en")).toBeChecked();
      await expect(page.locator("#lang-de")).toBeChecked();
      await expect(page.locator("#lang-es")).not.toBeChecked();
      await expect(page.locator("#lang-fr")).not.toBeChecked();
      await expect(page.locator("#defaultLanguage")).toHaveValue("en");
      await expect(page.locator("#defaultLanguage option")).toHaveText(["English", "Deutsch"]);
    });

    test("only enabled languages can be the default", async ({ page }) => {
      await mockAdminConfigApi(page);
      await page.goto("/admin");

      await page.locator("#lang-es").check();
      await expect(page.locator("#defaultLanguage option")).toHaveText(["English", "Deutsch", "Español"]);

      // Dropping the current default moves it to the first language still enabled.
      await page.locator("#lang-en").uncheck();
      await expect(page.locator("#defaultLanguage option")).toHaveText(["Deutsch", "Español"]);
      await expect(page.locator("#defaultLanguage")).toHaveValue("de");
    });

    test("shows an error and disables Apply when no language is enabled", async ({ page }) => {
      await mockAdminConfigApi(page);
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
      await mockAdminConfigApi(page);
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
