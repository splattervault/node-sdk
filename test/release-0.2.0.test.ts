// 0.2.0: browser games (wss://): connectionUrl, waitUntilReady({ waitForConnection, requireSecureUrl }),
// serverPools.list, regions.nearest (a public route: no API key), and the regenerated API description.
import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  connectionUrl,
  MAX_PLAYER_IPS,
  type NearestRegionsAnswer,
  type PoolClaimRequest,
  type ReadySession,
  type ServerPool,
  SessionWaitError,
  SplatterVault,
  SplatterVaultError,
  type SessionConnection
} from "../src/index.js";
import { BASE, KEY, mockFetch, type Reply } from "./helpers/mockFetch.js";

const client = (fetch: ReturnType<typeof mockFetch>["fetch"]) => new SplatterVault({ apiKey: KEY, baseUrl: BASE, fetch, retry: { baseDelayMs: 1, maxDelayMs: 1 } });

const conn = (fields: Record<string, unknown>): SessionConnection =>
  ({ host: "203.0.113.10", primaryPort: 8100, ports: [], showHost: true, showPassword: false, ...fields }) as SessionConnection;

describe("connectionUrl", () => {
  it("answers the connection's url as the API sent it", () => {
    expect(connectionUrl(conn({ url: "wss://203.0.113.10:8100", tlsExpiresAt: "2026-12-11T10:00:00Z" }))).toBe("wss://203.0.113.10:8100");
  });

  it("is null when there is no url: it never builds one from host and port", () => {
    expect(connectionUrl(conn({}))).toBeNull();
    expect(connectionUrl(conn({ url: "" }))).toBeNull();
    expect(connectionUrl(conn({ url: null }))).toBeNull();
    expect(connectionUrl(conn({ url: 42 }))).toBeNull();
    expect(connectionUrl(null)).toBeNull();
    expect(connectionUrl(undefined)).toBeNull();
  });
});

describe("sessions.waitUntilReady: connection", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const session = (fields: Partial<ReadySession> & Record<string, unknown>): Reply => ({
    status: 200,
    body: { id: 7, status: "Active", ready: true, readyAt: "2026-12-05T10:00:00Z", readyDeadlineAt: null, connection: null, ...fields }
  });

  async function settle<T>(p: Promise<T>, stepMs = 500, maxSteps = 2000): Promise<T> {
    let done = false;
    const out = p.finally(() => {
      done = true;
    });
    for (let i = 0; i < maxSteps && !done; i++) await vi.advanceTimersByTimeAsync(stepMs);
    return out;
  }

  it("by default a ready session is returned even before its port is known (as in 0.1)", async () => {
    const { fetch, calls } = mockFetch(session({ connection: conn({ primaryPort: null }) }));
    await expect(client(fetch).sessions.waitUntilReady(7)).resolves.toMatchObject({ connection: { primaryPort: null } });
    expect(calls).toHaveLength(1);
  });

  it("waitForConnection: waits until the connection has a host and the port players join on", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const { fetch, calls } = mockFetch(
      session({ connection: null }),
      session({ connection: conn({ host: null }) }),
      session({ connection: conn({ primaryPort: null }) }),
      session({ connection: conn({}) })
    );
    const ready = await settle(client(fetch).sessions.waitUntilReady(7, { waitForConnection: true }));
    expect(ready.connection).toMatchObject({ host: "203.0.113.10", primaryPort: 8100 });
    expect(calls).toHaveLength(4);
  });

  it("waitForConnection still waits for the game's ready signal unless waitForGameReady is false", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const notReady = mockFetch(session({ ready: false, connection: conn({}) }), session({ ready: true, connection: conn({}) }));
    await settle(client(notReady.fetch).sessions.waitUntilReady(7, { waitForConnection: true }));
    expect(notReady.calls).toHaveLength(2);
    const early = mockFetch(session({ ready: false, connection: conn({}) }));
    await settle(client(early.fetch).sessions.waitUntilReady(7, { waitForConnection: true, waitForGameReady: false }));
    expect(early.calls).toHaveLength(1);
  });

  it("requireSecureUrl: waits until the connection has its wss:// url (and implies waitForConnection)", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const url = "wss://203.0.113.10:8100";
    const { fetch, calls } = mockFetch(
      session({ status: "Pending", ready: false, connection: null }),
      session({ connection: conn({ primaryPort: null }) }),
      session({ connection: conn({}) }),
      session({ connection: conn({ url, tlsExpiresAt: "2026-12-11T10:00:00Z" }) })
    );
    const ready = await settle(client(fetch).sessions.waitUntilReady(7, { requireSecureUrl: true }));
    expect(connectionUrl(ready.connection)).toBe(url);
    expect(calls).toHaveLength(4);
  });

  it("a game without Browser players never gets a url: wait_timeout says what was missing", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const { fetch } = mockFetch(session({ connection: conn({}) }));
    const err = await settle(client(fetch).sessions.waitUntilReady(7, { requireSecureUrl: true, timeoutMs: 20_000 }).catch((e: unknown) => e));
    expect(err).toBeInstanceOf(SessionWaitError);
    expect(err).toMatchObject({ code: "wait_timeout", sessionStatus: "Active" });
    expect((err as Error).message).toMatch(/no wss:\/\/ url yet: is Browser players \(secure WebSockets\) turned on/);

    const noPort = mockFetch(session({ connection: conn({ primaryPort: null }) }));
    const err2 = await settle(client(noPort.fetch).sessions.waitUntilReady(7, { waitForConnection: true, timeoutMs: 20_000 }).catch((e: unknown) => e));
    expect((err2 as Error).message).toMatch(/last status: Active, no connection port yet/);
  });

  it("a session that ends while waiting rejects with session_ended, as before", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const { fetch } = mockFetch(session({ connection: conn({}) }), session({ status: "Not Active", stopReason: "GAME_CRASH" }));
    const err = await settle(client(fetch).sessions.waitUntilReady(7, { requireSecureUrl: true }).catch((e: unknown) => e));
    expect(err).toMatchObject({ code: "session_ended", stopReason: "GAME_CRASH" });
  });
});

describe("serverPools.list", () => {
  it("GET /server-pools, with the API key, optionally of one organization", async () => {
    const pool: ServerPool = { id: 12, name: "NYC warm", gameTypeConfigId: 9, region: "NYC3", status: "active", autoClaim: true, liveBurnPerMinute: 0.02 };
    const { fetch, calls } = mockFetch({ status: 200, body: [pool] });
    await expect(client(fetch).serverPools.list({ organizationId: 7 })).resolves.toEqual([pool]);
    expect(calls[0]).toMatchObject({ method: "GET", url: `${BASE}/server-pools?organizationId=7` });
    expect(calls[0]!.headers["x-api-key"]).toBe(KEY);
  });
});

describe("regions.nearest", () => {
  const answer: NearestRegionsAnswer = { regions: [{ slug: "NYC3", name: "New York 3" }], basis: "players", playersLocated: 1 };

  it("sends the players' addresses WITHOUT the API key (a public route)", async () => {
    const { fetch, calls } = mockFetch({ status: 503, body: { name: "x", message: "busy" } }, { status: 200, body: answer });
    await expect(client(fetch).regions.nearest(["198.51.100.23"])).resolves.toEqual(answer);
    expect(calls).toHaveLength(2); // a lookup: retried after a transient failure
    for (const call of calls) {
      expect(call).toMatchObject({ method: "POST", url: `${BASE}/regions/nearest`, body: { playerIps: ["198.51.100.23"] } });
      expect(call.headers["x-api-key"]).toBeUndefined();
      expect(call.headers["authorization"]).toBeUndefined();
    }
  });

  it("no addresses: an empty body (ranked from your server's own address)", async () => {
    const { fetch, calls } = mockFetch({ status: 200, body: { ...answer, basis: "requester", playersLocated: 0 } });
    await client(fetch).regions.nearest();
    expect(calls[0]!.body).toEqual({});
  });

  it("refuses more than 32 addresses, or anything but strings, before sending", () => {
    const sv = client(mockFetch({ status: 200, body: answer }).fetch);
    expect(MAX_PLAYER_IPS).toBe(32);
    expect(() => sv.regions.nearest(Array.from({ length: 33 }, (_, i) => `198.51.100.${i}`))).toThrow(RangeError);
    expect(() => sv.regions.nearest([42 as unknown as string])).toThrow(TypeError);
    expect(() => sv.regions.nearest("198.51.100.1" as unknown as string[])).toThrow(TypeError);
  });

  it("the rate limiter's 429 ({ success: false, error: <sentence> }, X-RateLimit-Reset): no code, the sentence, retryAfter", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-05T10:00:00Z"));
    try {
      const reset = String(Date.parse("2026-12-05T10:00:42Z") / 1000);
      const { fetch, calls } = mockFetch({
        status: 429,
        body: { success: false, error: "Too many requests. Please try again later." },
        headers: { "x-ratelimit-limit": "120", "x-ratelimit-remaining": "0", "x-ratelimit-reset": reset }
      });
      const err = await client(fetch).regions.nearest(["198.51.100.23"]).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(SplatterVaultError);
      expect(err).toMatchObject({ status: 429, code: null, retryAfter: 42, isTransient: true });
      expect((err as Error).message).toContain("Too many requests. Please try again later.");
      expect(calls).toHaveLength(1); // 42 s is longer than retry.maxRetryAfterMs (10 s): thrown, for you to schedule
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("the API description (regenerated)", () => {
  const spec = JSON.parse(readFileSync(new URL("../openapi/studio-api.json", import.meta.url), "utf8")) as {
    components: { schemas: Record<string, { properties?: Record<string, { description?: string; items?: { properties?: Record<string, unknown> } }> }> };
  };
  const schemas = spec.components.schemas;

  it("SessionConnection has url and tlsExpiresAt (and the primary port's entry its url)", () => {
    const props = schemas["SessionConnection"]?.properties ?? {};
    expect(props["url"]?.description).toMatch(/wss:\/\//);
    expect(props["tlsExpiresAt"]).toBeDefined();
    expect(props["ports"]?.items?.properties?.["url"]).toBeDefined();
    const typed: SessionConnection = { host: "203.0.113.10", primaryPort: 8100, url: "wss://203.0.113.10:8100", tlsExpiresAt: "2026-12-11T10:00:00Z" };
    expect(connectionUrl(typed)).toBe("wss://203.0.113.10:8100");
  });

  it("PoolClaimRequest lists every field the claim takes, and ttlSeconds never ends a match", () => {
    const props = schemas["PoolClaimRequest"]?.properties ?? {};
    expect(Object.keys(props)).toEqual(
      expect.arrayContaining(["friendlyName", "mode", "idleTimeoutMinutes", "scheduledEndTime", "presetId", "argOverrides", "configFileOverrides", "autoDestroyOnProcessExit", "isLive", "shareConnectionInfo", "ttlSeconds"])
    );
    expect(props["ttlSeconds"]?.description).toMatch(/never ends/);
    const body: PoolClaimRequest = { argOverrides: { "--match-ticket": "t" }, idleTimeoutMinutes: 10, scheduledEndTime: "2026-12-05T12:00:00Z" };
    expect(body.argOverrides).toBeDefined();
  });
});
