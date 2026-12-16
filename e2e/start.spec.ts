import { expect, test } from "@playwright/test";
import { SAMPLE_ITEMS } from "../sampleMode.ts";

test.describe("/start page", () => {
  // start.html unconditionally loads the real Twilio Sync SDK from a CDN,
  // and page.goto waits for the load event — stub it so these tests don't
  // depend on that external network call's latency.
  test.beforeEach(async ({ page }) => {
    await page.route("https://media.twiliocdn.com/**", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/javascript",
        body: "window.Twilio = { Sync: { Client: function() { return { map: async () => ({ get: async () => null, on: () => {} }) }; } } };",
      });
    });
  });

  // The app project's server has no stored event, so it runs in sample mode:
  // a barista booth with the built-in menu.
  test("renders the persona and menu of the sample booth (barista)", async ({ page }) => {
    await page.goto("/start");

    await expect(page.locator(".hero-brand-text")).toHaveText("Twilio Cafe");
    await expect(page.locator(".identity-role")).toContainText("Barista");
    await expect(page.locator(".hero img")).toHaveAttribute("src", "/barista.png");

    // Menu summary card should mention the menu items.
    await expect(page.locator(".card.optional .card-desc")).toContainText(SAMPLE_ITEMS[0].title);
  });

  test("shows the phone number override input when ALLOW_PHONE_NUMBER_OVERRIDE is enabled", async ({ page }) => {
    await page.goto("/start");
    await expect(page.locator("#phoneInput")).toBeVisible();
  });

  test("start button is enabled and ready before any interaction", async ({ page }) => {
    await page.goto("/start");
    await expect(page.locator("#startBtn")).toBeEnabled();
    await expect(page.locator("#statusMsg")).toHaveText("");
  });
});
