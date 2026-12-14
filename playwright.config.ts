import { defineConfig } from "@playwright/test";

// Dummy-but-well-formed Twilio/OpenAI credentials so the real server.ts can
// boot without any live Twilio/OpenAI network dependency:
// - TAC's Conversation Orchestrator only initializes (and calls out to
//   Twilio) when TWILIO_CONVERSATION_CONFIGURATION_ID is set, so it's
//   deliberately omitted here — voice-only mode is a no-op at startup.
// - TWILIO_TAC_KNOWLEDGE_BASE_ID is omitted for the same reason (knowledge
//   base client creation is skipped when unset).
// - SKIP_SYNC_CONFIG_FETCH short-circuits config.ts's one live Sync read, so
//   this server has no stored event and runs in sample mode. (The event flows
//   are tested on the demo project below, which has a Sync stand-in and a fake
//   Mixologist.)
// Every var the app reads is set explicitly (even to "") so a real local
// .env file never leaks a credential or config value into the test run.
const TEST_ENV: Record<string, string> = {
  TWILIO_ACCOUNT_SID: "ACtest00000000000000000000000000",
  TWILIO_AUTH_TOKEN: "test_auth_token",
  TWILIO_API_KEY: "SKtest00000000000000000000000000",
  TWILIO_API_SECRET: "test_api_secret",
  TWILIO_PHONE_NUMBER: "+15550001234",
  TWILIO_SYNC_SERVICE_SID: "IStest00000000000000000000000000",
  TWILIO_CONVERSATION_CONFIGURATION_ID: "",
  TWILIO_TAC_CI_CONFIGURATION_ID: "",
  TWILIO_TAC_KNOWLEDGE_BASE_ID: "",
  OPENAI_API_KEY: "sk-test",
  ADMIN_USER: "e2e-user",
  ADMIN_PASS: "e2e-pass",
  SIP_PHONE_ADDRESS: "+15550005678,sip:booth2@example.com",
  NGROK_BASE_URL: "http://localhost:8931",
  MIXOLOGIST_BASE_URL: "http://localhost:9",
  MIXOLOGIST_AUTH: "user:pass",
  ALLOW_PHONE_NUMBER_OVERRIDE: "true",
  ATTRACT_MODE: "false",
  ATTRACT_DEV: "true",
  PORT: "8931",
  SKIP_SYNC_CONFIG_FETCH: "true",
  LANGUAGES: "en,de",
};

// The offline demo (scripts/demo/run.sh) on its own port: a fake `twilio`
// package and in-memory Sync, so a full start → call → summary run needs no
// credentials or SIP phone. Locally DEMO_UNCOMMITTED=1 makes the run test your
// working tree rather than the last commit; CI tests the checked-out commit. Every DEMO_* variable is set
// explicitly so one exported in your shell can't change the run. Short steps
// and retry delays keep the scripted calls quick; the summary delay stays long
// enough to see the page's loading state.
const DEMO_PORT = 8932;
const DEMO_ENV: Record<string, string> = {
  DEMO_UNCOMMITTED: process.env.CI ? "0" : "1",
  DEMO_PORT: String(DEMO_PORT),
  DEMO_SCENARIO: "happy",
  DEMO_LANGUAGES: "en,de,es,fr",
  // No event: the demo starts in sample mode. The spec picks events through
  // /admin, against the demo's fake Mixologist.
  DEMO_EVENT: "",
  DEMO_EVENT_DISPLAY_NAME: "",
  DEMO_ATTRACT: "1",
  DEMO_STEP_MS: "400",
  DEMO_SUMMARY_DELAY_MS: "2000",
  DEMO_RETRY_DELAY_MS: "300",
};

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: "list",
  use: {
    trace: "retain-on-failure",
  },
  projects: [
    {
      name: "app",
      testIgnore: /demo\.spec\.ts/,
      use: { baseURL: "http://localhost:8931" },
    },
    {
      name: "demo",
      testMatch: /demo\.spec\.ts/,
      // One shared in-memory demo server: the spec runs its tests in order.
      fullyParallel: false,
      use: { baseURL: `http://localhost:${DEMO_PORT}` },
    },
  ],
  webServer: [
    {
      // Started from e2e/ (the app only uses file-relative paths), because
      // loadEnv.ts reads .env from the working directory and lets it override
      // every value above. e2e/ has no .env, so a developer's can't leak in.
      command: "npx tsx ../server.ts",
      cwd: "e2e",
      url: "http://localhost:8931/health",
      reuseExistingServer: !process.env.CI,
      env: TEST_ENV,
      timeout: 30_000,
    },
    {
      command: "scripts/demo/run.sh",
      url: `http://localhost:${DEMO_PORT}/health`,
      // Never reuse: a demo left running from another branch would silently
      // test the wrong code. If the port is taken, Playwright says so.
      reuseExistingServer: false,
      env: DEMO_ENV,
      timeout: 120_000,
      // SIGTERM (not SIGKILL) so run.sh removes its worktree on the way out.
      gracefulShutdown: { signal: "SIGTERM", timeout: 10_000 },
    },
  ],
});
