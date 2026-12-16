/**
 * Runtime booth configuration — the admin-editable settings and the selected
 * Mixologist event snapshot (stored in a Twilio Sync Document), merged with
 * env-var defaults and the built-in sample menu. Resolved once at process
 * startup; the /admin page writes to Sync and restarts the process to apply
 * changes, so nothing here needs to be re-read mid-process.
 */
import "./loadEnv.ts";
import { getBoothConfigOrThrow } from "./sync.ts";
import { mergeBoothConfig } from "./boothConfig.ts";

// Tests boot the server without real Twilio credentials — skip the live Sync
// fetch so startup doesn't depend on network access.
//
// A missing document is fine (fresh deploy: sample mode), but a Sync outage is
// not: reading it as "no config" would silently turn a configured booth into a
// sample-mode one that drops its orders. So retry, then fail to start and let
// the supervisor try again.
async function loadStoredConfig() {
  for (let attempt = 1; ; attempt++) {
    try {
      return await getBoothConfigOrThrow();
    } catch (err) {
      if (attempt >= 3) throw new Error(`Could not read the booth config from Twilio Sync: ${String(err)}`);
      console.error(`[config] Reading the booth config failed (attempt ${attempt}/3), retrying:`, err);
      await new Promise((r) => setTimeout(r, 1000 * attempt));
    }
  }
}

const stored = process.env.SKIP_SYNC_CONFIG_FETCH === "true" ? {} : await loadStoredConfig();

export const resolvedConfig = mergeBoothConfig(stored);
