import { config } from "dotenv";

/**
 * Importing this module loads .env, overriding any pre-existing
 * shell-exported vars.
 *
 * Some developers have TWILIO_ACCOUNT_SID / TWILIO_API_KEY / etc. exported
 * globally in their shell (via ~/.zshrc or a zsh dotenv plugin). Without
 * `override: true`, dotenv silently no-ops for any var already in
 * process.env, so the wrong Twilio account gets used and calls go to the
 * wrong project.
 *
 * In production (Azure Container Apps) there is no .env in the image (see
 * .dockerignore), so `override: true` is safe — dotenv just doesn't find
 * anything to load and the platform-provided env vars stand.
 *
 * ES modules are evaluated once, in import order, so `import "./loadEnv.ts"`
 * as the first import of every entry point (and of any module that reads
 * process.env while it loads, like agent.ts and config.ts) guarantees .env is
 * loaded before anything reads it, and only loaded once.
 */
config({ override: true });
