// Pure merge of the stored booth config (the /admin Sync document) with
// env-var defaults, and the snapshot helpers around it. Only imports types
// (erased at runtime) from sync.ts, so it stays dependency-free and can be unit
// tested without a Twilio client.

import type { BoothConfig } from "./sync.ts";
import { parseSipAddresses } from "./sipAddresses.ts";
import { isLanguage, parseLanguages, type Language } from "./i18n/index.ts";
import { isMode, type MenuItem, type MixologistEvent, type Mode } from "./mixologist.ts";
import { SAMPLE_BOOTH } from "./sampleMode.ts";

// A stored list wins unless it is empty or holds nothing we support (e.g. a
// language removed in a later release); then LANGUAGES, then English.
function resolveLanguages(stored: unknown): Language[] {
  const valid = Array.isArray(stored) ? [...new Set(stored.filter(isLanguage))] : [];
  return valid.length ? valid : parseLanguages(process.env.LANGUAGES);
}

export interface EventSnapshot {
  eventSlug: string;
  eventTitle: string;
  mode: Mode;
  items: MenuItem[];
  modifiers: string[];
  mixologistSyncedAt: string;
}

const isText = (v: unknown): v is string => typeof v === "string";

/** The stored event snapshot, or null if there is none (or it is unusable). Legacy fields are ignored. */
export function readSnapshot(stored: BoothConfig): EventSnapshot | null {
  if (!isText(stored.eventSlug) || !stored.eventSlug.trim()) return null;
  if (!isMode(stored.mode) || !Array.isArray(stored.items) || !Array.isArray(stored.modifiers)) return null;
  const items = stored.items.filter(
    (i): i is MenuItem => !!i && isText(i.title) && i.title.trim() !== "",
  ).map((i) => ({
    title: i.title,
    shortTitle: isText(i.shortTitle) ? i.shortTitle : "",
    description: isText(i.description) ? i.description : "",
  }));
  if (items.length === 0) return null;
  return {
    eventSlug: stored.eventSlug,
    eventTitle: isText(stored.eventTitle) ? stored.eventTitle : stored.eventSlug,
    mode: stored.mode,
    items,
    modifiers: stored.modifiers.filter((m): m is string => isText(m) && m.trim() !== ""),
    mixologistSyncedAt: isText(stored.mixologistSyncedAt) ? stored.mixologistSyncedAt : "",
  };
}

export type SnapshotStatus = "up_to_date" | "changed" | "not_listed";

/**
 * Compares the event as Mixologist has it now with the stored snapshot: the
 * mode, the items (title, short title, description, in order) and the
 * modifiers. "not_listed" means Mixologist no longer offers the event.
 */
export function compareWithSnapshot(live: MixologistEvent | undefined, snapshot: EventSnapshot): SnapshotStatus {
  if (!live) return "not_listed";
  const same =
    live.mode === snapshot.mode &&
    live.items.length === snapshot.items.length &&
    live.items.every((item, i) => {
      const saved = snapshot.items[i];
      return item.title === saved.title && item.shortTitle === saved.shortTitle && item.description === saved.description;
    }) &&
    live.modifiers.length === snapshot.modifiers.length &&
    live.modifiers.every((m, i) => m === snapshot.modifiers[i]);
  return same ? "up_to_date" : "changed";
}

/** What gets stored for an event just fetched from Mixologist. */
export function snapshotFromEvent(event: MixologistEvent, now: Date = new Date()): EventSnapshot {
  return {
    eventSlug: event.slug,
    eventTitle: event.title,
    mode: event.mode,
    items: event.items,
    modifiers: event.modifiers,
    mixologistSyncedAt: now.toISOString(),
  };
}

/** A stored config with its event snapshot replaced (or removed, if null). Only known fields are kept, so legacy ones disappear on the next write. */
export function withSnapshot(stored: BoothConfig, snapshot: EventSnapshot | null): BoothConfig {
  return {
    ...(stored.attractMode !== undefined && { attractMode: stored.attractMode }),
    ...(stored.allowPhoneNumberOverride !== undefined && { allowPhoneNumberOverride: stored.allowPhoneNumberOverride }),
    ...(stored.eventDisplayName !== undefined && { eventDisplayName: stored.eventDisplayName }),
    ...(stored.useMockData !== undefined && { useMockData: stored.useMockData }),
    ...(stored.sipPhoneAddress !== undefined && { sipPhoneAddress: stored.sipPhoneAddress }),
    ...(stored.languages !== undefined && { languages: stored.languages }),
    ...snapshot,
  };
}

export function mergeBoothConfig(stored: BoothConfig) {
  const sipPhoneAddresses = parseSipAddresses(process.env.SIP_PHONE_ADDRESS ?? "");
  const sipPhoneAddress = stored.sipPhoneAddress && sipPhoneAddresses.includes(stored.sipPhoneAddress)
    ? stored.sipPhoneAddress
    : sipPhoneAddresses[0] ?? "";

  const savedSnapshot = readSnapshot(stored);
  const useMockData = stored.useMockData === true;
  // Mock data wins over a stored snapshot, which stays in Sync untouched.
  const snapshot = useMockData ? null : savedSnapshot;
  const event = snapshot ?? {
    eventSlug: "",
    eventTitle: "",
    mode: SAMPLE_BOOTH.mode,
    items: SAMPLE_BOOTH.items.map((i) => ({ ...i })),
    modifiers: [...SAMPLE_BOOTH.modifiers],
    mixologistSyncedAt: "",
  };

  return {
    attractMode: stored.attractMode ?? (process.env.ATTRACT_MODE === "true"),
    allowPhoneNumberOverride: stored.allowPhoneNumberOverride ?? (process.env.ALLOW_PHONE_NUMBER_OVERRIDE === "true"),
    eventDisplayName: (stored.eventDisplayName ?? "").trim(),
    sipPhoneAddress,
    languages: resolveLanguages(stored.languages),
    // True when no event snapshot is stored, or mock data is switched on: the
    // booth then runs the built-in sample menu and keeps orders in memory.
    sampleMode: snapshot === null,
    useMockData,
    // The event saved in Sync, even while mock data hides it (for /admin).
    savedEvent: savedSnapshot && {
      slug: savedSnapshot.eventSlug,
      title: savedSnapshot.eventTitle,
      syncedAt: savedSnapshot.mixologistSyncedAt,
      mode: savedSnapshot.mode,
      items: savedSnapshot.items,
      modifiers: savedSnapshot.modifiers,
    },
    ...event,
  };
}

export type BoothSettings = ReturnType<typeof mergeBoothConfig>;
