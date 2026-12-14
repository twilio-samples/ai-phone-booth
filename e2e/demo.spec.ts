import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

// Runs against the offline demo server (scripts/demo/run.sh, see the "demo"
// project in playwright.config.ts): the real app code, with a fake Twilio and
// scripted calls instead of a SIP phone and OpenAI. The tests share that one
// in-memory server, so they run in order and each starts from /demo/reset.
test.describe.configure({ mode: "serial" });

const ADMIN_AUTH = "Basic " + Buffer.from("demo:demo").toString("base64");
const CALL_URL = /\/call\?callSid=CA[0-9a-f]{32}$/;
const SUMMARY_URL = /\/summary\?callSid=CA[0-9a-f]{32}$/;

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
    await expect(page.locator(".identity-role")).toContainText("Mixologist");
    await expect(page.locator("#demoBadge")).toHaveText("DEMO · happy");
    await page.locator("#startBtn").click();

    // Call page: transcript streams in and every task gets ticked off.
    await page.waitForURL(CALL_URL);
    await expect(page.locator("#callStatus")).toContainText("Live");
    const feed = page.locator("#feed");
    await expect(feed).toContainText("What's in the Irish Lovers?");
    await expect(feed).toContainText("what does Twilio actually do?");
    await expect(feed).toContainText(/your Irish Lovers is order number 10\d/);
    for (const task of ["#task-question", "#task-twilio", "#task-order"]) {
      await expect(page.locator(task)).toHaveClass(/done/);
    }
    await expect(page.locator("#observationsList")).toContainText("Curious about the Irish Lovers");

    // Hang-up redirects to the summary, which waits for the (fake)
    // Conversation Intelligence result before showing it.
    await page.waitForURL(SUMMARY_URL);
    await expect(page.locator("#summaryText")).toHaveText("Generating summary…");
    await expect(page.locator("#summaryText")).toContainText("ordered the Irish Lovers");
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
    await expect(page.locator("#feed")).toContainText(/your Irish Lovers is order number 10\d/);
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

// Last: it restarts the server (and leaves the stored config changed).
test.describe("/admin", () => {
  test("saving a new persona restarts the server into it", async ({ page, request }) => {
    const get = async () => (await request.get("/api/admin/config", { headers: { Authorization: ADMIN_AUTH } })).json();
    const save = async (config: object) => {
      const res = await request.post("/api/admin/config", { headers: { Authorization: ADMIN_AUTH }, data: config });
      expect(res.ok()).toBe(true);
    };
    const { config } = await get();
    const drinksMenu = "Irish Lovers(Espresso, Whiskey),Shakerato Lovers,Blue Gin Lovers";

    try {
      await save({ ...config, drinkType: "smoothie", menuItems: "Calma(Mango, Ginger),Macarena(Strawberry)" });
      await expect.poll(() => brandText(request), { timeout: 30_000 }).toBe("Smoothie Bar");

      await page.goto("/start");
      await expect(page.locator(".identity-role")).toContainText("Smoothie Bartender");
      await expect(page.locator(".card.optional .card-desc")).toContainText("Calma");
    } finally {
      await save({ ...config, drinkType: "drinks", menuItems: drinksMenu });
      await expect.poll(() => brandText(request), { timeout: 30_000 }).toBe("Cocktail Bar");
    }
  });
});
