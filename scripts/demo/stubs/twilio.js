// Offline stand-in for the `twilio` npm package, installed into the demo
// worktree's node_modules by scripts/demo/run.sh. Covers only the calls the
// app makes: outbound calls, Sync maps/documents, and Sync access tokens.
// The typed surface is in twilio.d.ts: `pnpm typecheck` checks the app only
// uses what is declared there, and that the real SDK matches it.
//
// Sync state is held in memory and mirrored to DEMO_STATE_FILE (inside the
// throwaway worktree) so it survives the restart /admin triggers after a
// config save. `demo.events` lets scripts/demo/stubs/demo.ts drive a fake call
// and push Sync updates to the browser.
import { EventEmitter } from "node:events";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

const events = new EventEmitter();
const stateFile = process.env.DEMO_STATE_FILE;
function loadState() {
  const fresh = { maps: {}, documents: {} };
  if (!stateFile || !existsSync(stateFile)) return fresh;
  try {
    return JSON.parse(readFileSync(stateFile, "utf8"));
  } catch (err) {
    // A hard kill mid-write leaves truncated JSON; don't crash at import.
    console.log(`[demo] Ignoring unreadable state file (${err.message}); starting from fresh state.`);
    return fresh;
  }
}
const state = loadState();
const calls = new Map();

// A fresh demo starts with a stored event snapshot if DEMO_EVENT names one of
// the fake Mixologist's events (events.json, via DEMO_EVENTS_FILE), as if an
// admin had picked it in /admin; without it the booth starts in sample mode.
// The display name is seeded too. An existing state file (a restart after an
// /admin save) is never overwritten.
function seedBoothConfig() {
  const slug = process.env.DEMO_EVENT;
  const displayName = process.env.DEMO_EVENT_DISPLAY_NAME;
  if ("boothConfig" in state.documents || (!slug && !displayName)) return;
  const config = {};
  if (displayName) config.eventDisplayName = displayName;
  if (slug) {
    const events = JSON.parse(readFileSync(process.env.DEMO_EVENTS_FILE, "utf8"));
    const event = events.find((e) => e.slug === slug);
    if (!event) {
      throw new Error(`[demo] Unknown DEMO_EVENT "${slug}". Use one of: ${events.map((e) => e.slug).join(", ")}`);
    }
    Object.assign(config, {
      eventSlug: event.slug,
      eventTitle: event.title,
      mode: event.mode,
      items: event.items,
      modifiers: event.modifiers,
      mixologistSyncedAt: new Date().toISOString(),
    });
  }
  state.documents.boothConfig = config;
  save();
}

// Wraps a stand-in object so reading anything it doesn't implement throws a
// clear error instead of an obscure "x is not a function" further down.
function strict(path, target) {
  return new Proxy(target, {
    get(t, prop, receiver) {
      if (typeof prop === "symbol" || prop === "then" || Object.hasOwn(t, prop)) return Reflect.get(t, prop, receiver);
      throw new Error(
        `[demo] The twilio stand-in doesn't implement ${path}.${prop}. ` +
        `Add it to scripts/demo/stubs/twilio.js and twilio.d.ts.`,
      );
    },
  });
}

function save() {
  if (stateFile) writeFileSync(stateFile, JSON.stringify(state));
}

seedBoothConfig();

function sid(prefix) {
  return prefix + randomBytes(16).toString("hex");
}

function restError(status, message) {
  return Object.assign(new Error(`[demo] ${message}`), { status });
}

function syncMapItems(mapName) {
  const items = () => {
    const map = state.maps[mapName];
    if (!map) throw restError(404, `Sync map ${mapName} not found`);
    return map;
  };
  const toResource = (key, data) => ({ key, data, mapSid: mapName });
  const write = (key, data) => {
    items()[key] = data;
    save();
    events.emit("syncItemUpdated", { mapName, key, data });
    return toResource(key, data);
  };
  const path = `sync.syncMaps(${mapName}).syncMapItems`;

  return strict(path, Object.assign(
    (key) => strict(`${path}(${key})`, {
      async fetch() {
        const map = items();
        if (!(key in map)) throw restError(404, `Sync map item ${mapName}/${key} not found`);
        return toResource(key, map[key]);
      },
      async update({ data }) {
        if (!(key in items())) throw restError(404, `Sync map item ${mapName}/${key} not found`);
        return write(key, data);
      },
      async remove() {
        const map = items();
        if (!(key in map)) throw restError(404, `Sync map item ${mapName}/${key} not found`);
        delete map[key];
        save();
        return true;
      },
    }),
    {
      async create({ key, data }) {
        if (key in items()) throw restError(409, `Sync map item ${mapName}/${key} already exists`);
        return write(key, data);
      },
      async list() {
        return Object.entries(items()).map(([key, data]) => toResource(key, data));
      },
    },
  ));
}

const syncMaps = strict("sync.syncMaps", Object.assign(
  (mapName) => strict(`sync.syncMaps(${mapName})`, {
    async fetch() {
      if (!state.maps[mapName]) throw restError(404, `Sync map ${mapName} not found`);
      return { uniqueName: mapName };
    },
    syncMapItems: syncMapItems(mapName),
  }),
  {
    async create({ uniqueName }) {
      if (state.maps[uniqueName]) throw restError(409, `Sync map ${uniqueName} already exists`);
      state.maps[uniqueName] = {};
      save();
      return { uniqueName };
    },
  },
));

const documents = strict("sync.documents", Object.assign(
  (name) => strict(`sync.documents(${name})`, {
    async fetch() {
      if (!(name in state.documents)) throw restError(404, `Sync document ${name} not found`);
      return { uniqueName: name, data: state.documents[name] };
    },
    async update({ data }) {
      if (!(name in state.documents)) throw restError(404, `Sync document ${name} not found`);
      state.documents[name] = data;
      save();
      return { uniqueName: name, data };
    },
  }),
  {
    async create({ uniqueName, data }) {
      state.documents[uniqueName] = data;
      save();
      return { uniqueName, data };
    },
  },
));

const callsApi = strict("calls", Object.assign(
  (callSid) => strict(`calls(${callSid})`, {
    async fetch() {
      const call = calls.get(callSid);
      if (!call) throw restError(404, `Call ${callSid} not found`);
      return call;
    },
    async update(params) {
      const call = calls.get(callSid);
      if (!call) throw restError(404, `Call ${callSid} not found`);
      if (params.status === "completed") {
        console.log(`[demo] Twilio: hang up ${callSid}`);
        events.emit("callHangup", call);
      }
      return call;
    },
  }),
  {
    async create(params) {
      const call = { sid: sid("CA"), to: params.to, from: params.from, url: params.url, status: "queued", duration: null };
      calls.set(call.sid, call);
      console.log(`[demo] Twilio: call ${call.sid} to ${params.to}`);
      events.emit("callCreated", call);
      return call;
    },
  },
));

const client = strict("client", {
  calls: callsApi,
  sync: strict("sync", { v1: strict("sync.v1", { services: () => strict("sync.v1.services()", { syncMaps, documents }) }) }),
});

class SyncGrant {
  constructor(options) { this.options = options; }
}

class AccessToken {
  static SyncGrant = SyncGrant;
  constructor(accountSid, keySid, secret, options) { this.identity = options?.identity; }
  addGrant() {}
  toJwt() { return "demo-sync-token"; }
}

function twilio() {
  return client;
}
twilio.jwt = strict("jwt", { AccessToken });

// Twilio's webhook signature check (the same HMAC-SHA1 scheme as the real SDK's
// getExpectedTwilioSignature): the URL followed by every POST parameter as
// name+value in name order, signed with the auth token.
twilio.validateRequest = function validateRequest(authToken, signature, url, params) {
  const data = Object.keys(params).sort().reduce((acc, key) => acc + key + params[key], url);
  const expected = Buffer.from(createHmac("sha1", authToken).update(data, "utf8").digest("base64"));
  const given = Buffer.from(String(signature));
  return given.length === expected.length && timingSafeEqual(given, expected);
};

export default twilio;

// Demo-only hooks, read by scripts/demo/stubs/demo.ts.
export const demo = {
  events,
  calls,
  getSyncItem(mapName, key) {
    return state.maps[mapName]?.[key];
  },
  getSyncMap(mapName) {
    return state.maps[mapName] ?? {};
  },
  // Forget every call and Sync map item (the booth config document stays).
  reset() {
    for (const name of Object.keys(state.maps)) state.maps[name] = {};
    calls.clear();
    save();
  },
};
