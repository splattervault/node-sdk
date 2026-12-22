// The contract between this SDK and the Studio API description (openapi/studio-api.json): every operation a studio's
// backend calls with its organization API key has exactly one client method, and every client method is one of them.
// Since 0.2.0 the SDK also calls public operations a studio backend needs (PUBLIC_SDK_OPS: no credential, sent without
// the key, except a keyOptional one on a call the key changes the answer of); every other public or player-token
// operation belongs to game clients.
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { HttpClient } from "../src/core/http.js";
import { DEFAULT_RETRY, OPERATIONS, SplatterVault } from "../src/index.js";
import { KEY, mockFetch } from "./helpers/mockFetch.js";
import { HELPERS, NAMESPACES, SURFACE } from "./surface.js";

interface SpecOperation {
  operationId: string;
  tags?: string[];
  security?: Record<string, string[]>[];
  parameters?: { name: string; in: string; required?: boolean }[];
}
const spec = JSON.parse(readFileSync(new URL("../openapi/studio-api.json", import.meta.url), "utf8")) as {
  paths: Record<string, Record<string, SpecOperation>>;
};

/** The tags of the routes a studio backend or game server calls (the player-token routes belong to game clients). */
const SERVER_TAGS = ["Regions", "Game-server sessions", "Billing", "Player sign-in (studio backend)", "Player data (studio backend)", "Store (studio backend)", "Player servers (studio backend)", "Voice (studio backend)"];

const specOps = Object.entries(spec.paths).flatMap(([path, item]) =>
  Object.entries(item)
    .filter(([, op]) => op && typeof op === "object" && typeof op.operationId === "string")
    .map(([method, op]) => ({ ...op, method: method.toUpperCase(), path }))
);
const orgKeyOps = specOps.filter((op) => (op.security ?? []).some((s) => "orgApiKey" in s));

/** The public operations (`security: []`) the SDK calls for a studio backend. */
const PUBLIC_SDK_OPS = ["regions.nearest", "regions.areas"];
/** Of those, the ones whose answer the API key changes ("for a private game, send your API key with gameKey"). */
const KEY_OPTIONAL_OPS = ["regions.areas"];
const publicOps = specOps.filter((op) => PUBLIC_SDK_OPS.includes(op.operationId));
const sdkOps = [...orgKeyOps, ...publicOps];

describe("contract with openapi/studio-api.json", () => {
  it("every orgApiKey operation is in a server tag (none is left out by the tag filter)", () => {
    const outside = orgKeyOps.filter((op) => !(op.tags ?? []).some((t) => SERVER_TAGS.includes(t)));
    expect(outside.map((op) => op.operationId)).toEqual([]);
  });

  it("OPERATIONS holds exactly the orgApiKey operations and the public ones the SDK calls", () => {
    const fromSpec = sdkOps.map((op) => op.operationId).sort();
    expect(Object.keys(OPERATIONS).sort()).toEqual(fromSpec);
  });

  it("the public operations are public in the description, and only they are sent without the API key", () => {
    expect(publicOps.map((op) => op.operationId).sort()).toEqual([...PUBLIC_SDK_OPS].sort());
    for (const op of publicOps) expect({ id: op.operationId, security: op.security }).toEqual({ id: op.operationId, security: [] });
    const keyless = Object.entries(OPERATIONS)
      .filter(([, op]) => "public" in op)
      .map(([id]) => id)
      .sort();
    expect(keyless).toEqual([...PUBLIC_SDK_OPS].sort());
  });

  it("only the public operations the API key can change the answer of may send it, and their descriptions say so", () => {
    const keyOptional = Object.entries(OPERATIONS)
      .filter(([, op]) => "keyOptional" in op)
      .map(([id]) => id)
      .sort();
    expect(keyOptional).toEqual([...KEY_OPTIONAL_OPS].sort());
    for (const id of keyOptional) expect(PUBLIC_SDK_OPS).toContain(id);
    for (const op of publicOps.filter((o) => KEY_OPTIONAL_OPS.includes(o.operationId))) {
      expect((op as unknown as { description?: string }).description).toMatch(/send your API key \(X-API-Key\)/);
    }
  });

  it("each operation's method and path match the description", () => {
    for (const op of sdkOps) {
      const mine = OPERATIONS[op.operationId as keyof typeof OPERATIONS];
      expect({ id: op.operationId, method: mine.method, path: mine.path }).toEqual({ id: op.operationId, method: op.method, path: op.path });
    }
  });

  it("exactly the operations that take an Idempotency-Key send one", () => {
    for (const op of sdkOps) {
      const takesKey = (op.parameters ?? []).some((p) => p.in === "header" && p.name.toLowerCase() === "idempotency-key");
      const mine = OPERATIONS[op.operationId as keyof typeof OPERATIONS];
      expect({ id: op.operationId, sendsKey: mine.retry === "idempotency-key" }).toEqual({ id: op.operationId, sendsKey: takesKey });
    }
  });

  // Every GET documents conditional requests (Express weak ETags: If-None-Match → 304). The SDK never makes one by
  // itself, so it never meets a 304 unless the caller sends If-None-Match (then it adds Cache-Control: max-age=0,
  // since Node's fetch would add no-cache and no 304 would come; a 304 then rejects with status 304: methods.test.ts).
  it("conditional requests are documented on GETs only, and the SDK sends no conditional header by itself", async () => {
    const responsesOf = (op: SpecOperation) => (op as unknown as { responses?: Record<string, { headers?: Record<string, unknown> }> }).responses ?? {};
    const conditional = orgKeyOps.filter(
      (op) => (op.parameters ?? []).some((p) => /^if-(none-)?match$/i.test(p.name)) || "304" in responsesOf(op)
    );
    expect(conditional.length).toBeGreaterThan(0);
    for (const op of conditional) expect({ id: op.operationId, method: op.method }).toEqual({ id: op.operationId, method: "GET" });

    // Every such operation, through the SDK's own pipeline, with dummy path parameters.
    const { fetch, calls } = mockFetch({ status: 200, body: {} });
    const http = new HttpClient({ apiKey: KEY, baseUrl: "https://api.test/rest", fetch, timeoutMs: 1000, retry: { ...DEFAULT_RETRY, maxRetries: 0 }, userAgent: "t" });
    for (const op of conditional) {
      const names = [...op.path.matchAll(/\{([^}]+)\}/g)].map((m) => m[1]!);
      await http.call(op.operationId as keyof typeof OPERATIONS, { path: Object.fromEntries(names.map((n) => [n, "1"])) });
    }
    expect(calls).toHaveLength(conditional.length);
    for (const call of calls) {
      expect(call.headers["if-none-match"]).toBeUndefined();
      expect(call.headers["if-match"]).toBeUndefined();
      expect(call.headers["cache-control"]).toBeUndefined();
    }
  });

  it("only GETs and documented-safe operations are retried without a condition", () => {
    const safeWrites = Object.entries(OPERATIONS)
      .filter(([, op]) => op.retry === "safe" && op.method !== "GET")
      .map(([id]) => id)
      .sort();
    // Each one is quoted in src/operations.ts: lookups, voice mute/unmute/update (setting a state, so repeating it changes nothing), imports ("the same rows again change nothing"), clearing data.
    expect(safeWrites).toEqual([
      "playerAuth.studio.importPlayers",
      "regions.nearest",
      "regions.playerAreas",
      "store.studio.importCatalog",
      "store.studio.importHoldings",
      "studioData.clearPlayerData",
      "studioData.getPlayersData",
      "studioData.importData",
      "studioData.resolvePlayers",
      "voice.mute",
      "voice.unmute",
      "voice.updateParticipant"
    ]);
    for (const [id, op] of Object.entries(OPERATIONS)) if (op.method === "GET") expect({ id, retry: op.retry }).toEqual({ id, retry: "safe" });
  });

  it("every operation has exactly one client method, and every method maps to one", () => {
    const mapped = Object.values(SURFACE).sort();
    expect(mapped).toEqual(Object.keys(OPERATIONS).sort());
    expect(new Set(mapped).size).toBe(mapped.length);
    for (const opId of Object.values(HELPERS)) expect(Object.keys(OPERATIONS)).toContain(opId);
  });

  it("the client has no method that is neither an operation nor a helper", () => {
    const { fetch } = mockFetch({ body: {} });
    const sv = new SplatterVault({ apiKey: KEY, fetch }) as unknown as Record<string, unknown>;
    const found: string[] = [];
    for (const ns of NAMESPACES) {
      const target = ns.split(".").reduce<unknown>((o, k) => (o as Record<string, unknown>)[k], sv) as object;
      expect(target, ns).toBeTypeOf("object");
      for (const name of Object.getOwnPropertyNames(Object.getPrototypeOf(target))) {
        if (name === "constructor") continue;
        if (typeof (target as Record<string, unknown>)[name] === "function") found.push(`${ns}.${name}`);
      }
    }
    expect(found.sort()).toEqual([...Object.keys(SURFACE), ...Object.keys(HELPERS)].sort());
    // The client's own namespaces are exactly the ones listed.
    const topLevel = Object.keys(sv).filter((k) => typeof sv[k] === "object" && sv[k] !== null);
    expect(topLevel.sort()).toEqual(NAMESPACES.filter((n) => !n.includes(".")).sort());
  });
});
