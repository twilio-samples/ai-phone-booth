// Order handling behind POST /api/beans/order, kept out of frontend.ts so it
// can be unit tested without Fastify or Twilio.
//
// Validation is the second line of defence behind the submit_order tool
// schema: only items and modifiers of the active event (or of the sample menu)
// are accepted, and the error text is written for the agent to act on.
//
// In sample mode nothing leaves the process: the order is appended to the
// in-memory list (sampleOrders.ts) and its number is returned.

import { mixologistAuthHeader, REQUEST_TIMEOUT_MS, type MenuItem } from "./mixologist.ts";
import { recordSampleOrder } from "./sampleOrders.ts";

export interface ActiveBooth {
  sampleMode: boolean;
  eventSlug: string;
  items: readonly Pick<MenuItem, "title">[];
  modifiers: readonly string[];
}

export type OrderResult =
  | { ok: true; orderNumber: string | number; item: string; modifiers: string[] }
  | { ok: false; status: number; error: string };

const spokenList = (values: readonly string[]) => values.join(", ");

/** Checks an order against the active menu. Returns the cleaned order, or an error for the agent. */
export function validateOrder(
  body: { item?: unknown; modifiers?: unknown },
  booth: Pick<ActiveBooth, "items" | "modifiers">,
): { ok: true; item: string; modifiers: string[] } | { ok: false; error: string } {
  const titles = booth.items.map((i) => i.title);
  if (typeof body.item !== "string" || !body.item) return { ok: false, error: "item is required" };
  if (!titles.includes(body.item)) {
    return { ok: false, error: `"${body.item}" is not on the menu. Available items: ${spokenList(titles)}. Ask the customer to choose one of them.` };
  }

  const raw = body.modifiers ?? [];
  if (!Array.isArray(raw) || !raw.every((m) => typeof m === "string")) {
    return { ok: false, error: "modifiers must be a list of text values (an empty list for none)." };
  }
  const modifiers = [...new Set(raw as string[])];
  const unknown = modifiers.filter((m) => !booth.modifiers.includes(m));
  if (unknown.length > 0) {
    return {
      ok: false,
      error: booth.modifiers.length === 0
        ? `This event has no modifiers, so "${unknown[0]}" is not available. Order the drink as it is.`
        : `"${unknown[0]}" is not available. The only options are: ${spokenList(booth.modifiers)}. Offer those or none.`,
    };
  }
  return { ok: true, item: body.item, modifiers };
}

export async function placeOrder(
  booth: ActiveBooth,
  body: { item?: unknown; modifiers?: unknown },
  callSid: string,
): Promise<OrderResult> {
  const checked = validateOrder(body, booth);
  if (!checked.ok) return { ok: false, status: 400, error: checked.error };
  const { item, modifiers } = checked;

  if (booth.sampleMode) {
    const orderNumber = recordSampleOrder({ item, modifiers, callSid });
    console.log(`[order] sample order #${orderNumber}: ${item}${modifiers.length ? ` (${modifiers.join(", ")})` : ""} (call ${callSid || "unknown"})`);
    return { ok: true, orderNumber, item, modifiers };
  }

  // Trimmed like every other Mixologist call (see request() in mixologist.ts).
  const base = process.env.MIXOLOGIST_BASE_URL?.trim();
  const auth = process.env.MIXOLOGIST_AUTH?.trim();
  if (!base || !auth) {
    console.error("[order] MIXOLOGIST_BASE_URL / MIXOLOGIST_AUTH are not set, so the order cannot be sent.");
    return { ok: false, status: 503, error: "Orders cannot be sent right now." };
  }

  const payload = {
    event: booth.eventSlug,
    order: {
      status: "queued",
      key: new Date().toISOString(),
      manual: true,
      address: "Manual Order",
      name: "AI Phone Booth",
      item,
      originalText: "",
      modifiers,
    },
  };

  // A failed order must not look placed: the agent is told, apologises, and the
  // order does not count as submitted (see executeTool in agent.ts).
  const failed: OrderResult = {
    ok: false,
    status: 502,
    error: "The order could not be sent to the bar right now. Apologise and ask the customer to try again in a moment or order at the counter.",
  };

  let orderNumber: string | number;
  try {
    const res = await fetch(`${base.replace(/\/$/, "")}/api/order`, {
      method: "POST",
      headers: {
        Authorization: mixologistAuthHeader(auth),
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const data = await res.json().catch(() => null) as { key?: string | number } | null;
    // A 2xx without an order number (empty body, a proxy's HTML page) is not a
    // placed order: there is nothing the guest could be given.
    if (!res.ok || data?.key === undefined || data.key === null || data.key === "") {
      console.error("[order] Mixologist error:", res.status, data);
      return failed;
    }
    orderNumber = data.key;
  } catch (err) {
    console.error("[order] Mixologist fetch error:", err);
    return failed;
  }
  return { ok: true, orderNumber, item, modifiers };
}
