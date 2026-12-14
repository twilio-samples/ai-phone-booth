// The surface of the `twilio` package that the booth uses, and that
// twilio.js implements. Two checks keep it honest (both run by `pnpm typecheck`):
//   - tsconfig.demo.json type-checks the app with `twilio` mapped to this
//     file, so using an SDK call that isn't declared here is a compile error;
//   - twilio.check.ts assigns the real SDK to these types, so a declaration
//     that doesn't match the real SDK is a compile error too.
import type { EventEmitter } from "node:events";

export interface DemoMapItem {
  key: string;
  data: any;
}

export interface DemoMapItemContext {
  fetch(): Promise<DemoMapItem>;
  update(params: { data: object; ttl?: number }): Promise<DemoMapItem>;
  remove(): Promise<boolean>;
}

export interface DemoMapItems {
  (key: string): DemoMapItemContext;
  create(params: { key: string; data: object; ttl?: number }): Promise<DemoMapItem>;
  list(params?: { limit?: number }): Promise<DemoMapItem[]>;
}

export interface DemoMapContext {
  fetch(): Promise<unknown>;
  syncMapItems: DemoMapItems;
}

export interface DemoMaps {
  (name: string): DemoMapContext;
  create(params: { uniqueName: string }): Promise<unknown>;
}

export interface DemoDocument {
  data: any;
}

export interface DemoDocuments {
  (name: string): {
    fetch(): Promise<DemoDocument>;
    update(params: { data: object }): Promise<DemoDocument>;
  };
  create(params: { uniqueName: string; data: object }): Promise<DemoDocument>;
}

export interface DemoCalls {
  (sid: string): {
    fetch(): Promise<{ status: string; duration: string }>;
    update(params: { status: "completed" }): Promise<unknown>;
  };
  create(params: {
    to: string;
    from: string;
    url: string;
    timeout?: number;
    statusCallback?: string;
    statusCallbackMethod?: string;
    statusCallbackEvent?: string[];
  }): Promise<{ sid: string }>;
}

export interface DemoClient {
  calls: DemoCalls;
  sync: {
    v1: {
      services(sid: string): { syncMaps: DemoMaps; documents: DemoDocuments };
    };
  };
}

export interface DemoAccessToken {
  addGrant(grant: unknown): void;
  toJwt(): string;
}

export interface DemoJwt {
  AccessToken: {
    new (
      accountSid: string,
      keySid: string,
      secret: string,
      options: { identity: string; ttl?: number },
    ): DemoAccessToken;
    SyncGrant: new (options: { serviceSid?: string }) => unknown;
  };
}

declare function twilio(
  username?: string,
  password?: string,
  options?: { accountSid?: string },
): DemoClient;
declare namespace twilio {
  const jwt: DemoJwt;
  function validateRequest(
    authToken: string,
    twilioHeader: string,
    url: string,
    params: Record<string, any>,
  ): boolean;
}
export default twilio;

export interface DemoCall {
  sid: string;
  to: string;
  url: string;
  from: string;
  status: string;
}

// Demo-only hooks, used by scripts/demo/stubs/demo.ts (not part of the SDK).
export declare const demo: {
  events: EventEmitter;
  calls: Map<string, DemoCall>;
  getSyncItem(mapName: string, key: string): any;
  getSyncMap(mapName: string): Record<string, any>;
  reset(): void;
};
