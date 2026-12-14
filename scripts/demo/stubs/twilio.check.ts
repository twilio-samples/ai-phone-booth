// Compile-time check only (never imported or run): the real `twilio` SDK must
// be assignable to the surface the demo stand-in declares in twilio.d.ts.
// If an SDK upgrade changes one of these shapes, `pnpm typecheck` fails here
// and the stand-in (twilio.js + twilio.d.ts) needs the same change.
import realTwilio from "twilio";
import type demoTwilio from "./twilio.js";
import type { DemoClient, DemoJwt } from "./twilio.js";

export const client: DemoClient = realTwilio("SKxxxxxxxx", "secret", { accountSid: "ACxxxxxxxx" });
export const jwt: DemoJwt = realTwilio.jwt;
export const validateRequest: typeof demoTwilio.validateRequest = realTwilio.validateRequest;
