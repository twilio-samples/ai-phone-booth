import { expect, type APIRequestContext } from "@playwright/test";
import twilio from "twilio";

// POSTs to a booth TwiML URL the way Twilio does, signed with the real SDK, so
// the server's signature check is exercised for real. The server rebuilds the
// signed URL from X-Forwarded-Proto and Host (as behind ngrok), so the request
// says which protocol it was signed for.
export async function postTwiml(
  request: APIRequestContext,
  url: string,
  authToken: string,
  { signature }: { signature?: string } = {},
) {
  const params = { CallSid: "CAe2e00000000000000000000000000000", From: "+15550001234", To: "+15550005678" };
  return request.post(url, {
    headers: {
      "X-Forwarded-Proto": new URL(url).protocol.replace(":", ""),
      "X-Twilio-Signature": signature ?? twilio.getExpectedTwilioSignature(authToken, url, params),
    },
    form: params,
  });
}

// The welcome greeting a ConversationRelay TwiML document will have spoken.
export function welcomeGreetingOf(twiml: string): string {
  const match = /welcomeGreeting="([^"]*)"/.exec(twiml);
  expect(match, `no welcomeGreeting in: ${twiml}`).not.toBeNull();
  return match![1]
    .replaceAll("&apos;", "'")
    .replaceAll("&quot;", '"')
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}
