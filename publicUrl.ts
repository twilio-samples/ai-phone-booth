/**
 * The public address of this server as Twilio sees it, read from the request's
 * proxy headers. One function, used in both places that need it, so the two
 * can never disagree:
 *
 *  - frontend.ts hands Twilio a webhook URL (the TwiML URL of a call), built
 *    from this address;
 *  - twiml.ts checks the signature of Twilio's request to that URL. Twilio
 *    signs the exact URL it called, so the check has to rebuild the same
 *    string.
 *
 * If these two were built differently (say one read `Host` and the other
 * `X-Forwarded-Host`), a proxy that sets the two headers to different values
 * would make every signature check fail: a 403 on every booth call, with
 * nothing in the app pointing at why.
 *
 * Both headers can hold a comma-separated list when several proxies add to
 * them ("https, http"); the first value is the one nearest the client, which
 * is what Twilio called, so that is the one we use (TAC's own /twiml does the
 * same). The host is `X-Forwarded-Host` if a proxy set it, else `Host`.
 */
import type { IncomingHttpHeaders } from "node:http";

/** The first value of a header that may be a list or comma-separated ("a, b" gives "a"). */
export function firstValue(header: string | string[] | undefined): string {
  const raw = Array.isArray(header) ? header[0] : header;
  return raw?.split(",")[0]?.trim() ?? "";
}

export function publicOrigin(headers: IncomingHttpHeaders): { proto: string; host: string } {
  return {
    proto: firstValue(headers["x-forwarded-proto"]) || "https",
    host: firstValue(headers["x-forwarded-host"]) || firstValue(headers.host),
  };
}
