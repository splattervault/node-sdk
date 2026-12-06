// 0.2.0: the whole match flow of examples/match-server.ts against a stubbed API: region AUTO + playerIps (or a pool
// claim with its fallback), wait for the game and the wss:// URL, hand it out, stop at the match's end.
import { afterEach, describe, expect, it, vi } from "vitest";

import { endMatch, type Match, nearestPool, serverForMatch } from "../examples/match-server.js";
import { SessionWaitError, SplatterVault } from "../src/index.js";
import { BASE, KEY, mockFetch, type RecordedRequest, type Reply } from "./helpers/mockFetch.js";

const match: Match = { id: "m-7", playerIps: ["198.51.100.7", "2001:db8::42"], ticket: "t-secret" };
const URL_WSS = "wss://203.0.113.10:8100";

/** A small stateful API: a session that boots, becomes ready, learns its port, then its wss:// URL. */
function api(options: { claim?: Reply[]; urlAfterReads?: number | null } = {}) {
  const claims = [...(options.claim ?? [])];
  let reads = 0;
  let stopped = false;
  const urlAfter = options.urlAfterReads === undefined ? 3 : options.urlAfterReads;
  const sessionState = (id: number) => {
    reads++;
    if (stopped) return { id, status: "Not Active", stopReason: "USER_STOPPED", connection: null };
    if (reads === 1) return { id, status: "Pending", ready: false, connection: null };
    const connection: Record<string, unknown> = { host: "203.0.113.10", primaryPort: reads >= 3 ? 8100 : null, ports: [], showHost: true, showPassword: false };
    if (urlAfter !== null && reads >= urlAfter) Object.assign(connection, { url: URL_WSS, tlsExpiresAt: "2026-12-11T10:00:00Z" });
    return { id, status: "Active", ready: true, readyAt: "2026-12-05T10:00:00Z", connection };
  };
  return mockFetch((req: RecordedRequest): Reply => {
    const path = req.url.slice(BASE.length);
    if (req.method === "POST" && path === "/credits/sessions") return { status: 201, body: { id: 901, status: "Pending", connection: null } };
    if (req.method === "POST" && path === "/server-pools/12/claim") {
      return claims.shift() ?? { status: 200, body: { sessionId: 902, serverInstanceId: 55, connection: null } };
    }
    const get = /^\/game-sessions\/(\d+)\?slim=true$/.exec(path);
    if (req.method === "GET" && get) return { status: 200, body: sessionState(Number(get[1])) };
    const stop = /^\/credits\/sessions\/(\d+)\/stop$/.exec(path);
    if (req.method === "POST" && stop) {
      stopped = true;
      return { status: 200, body: { session: { id: Number(stop[1]), status: "Not Active" }, totalHours: 0.4, totalCost: 0.54 } };
    }
    return { status: 404, body: { name: "NOT_FOUND", message: `no route ${req.method} ${path}` } };
  });
}

const client = (fetch: ReturnType<typeof mockFetch>["fetch"]) => new SplatterVault({ apiKey: KEY, baseUrl: BASE, fetch });

async function settle<T>(p: Promise<T>, stepMs = 500, maxSteps = 4000): Promise<T> {
  let done = false;
  const out = p.finally(() => {
    done = true;
  });
  for (let i = 0; i < maxSteps && !done; i++) await vi.advanceTimersByTimeAsync(stepMs);
  return out;
}

describe("examples/match-server.ts", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("creates near the players (region AUTO + playerIps), waits for the wss:// URL, and stops at the match's end", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.setSystemTime(new Date("2026-12-05T10:00:00Z"));
    const { fetch, calls } = api();
    const sv = client(fetch);
    const server = await settle(serverForMatch(sv, match, { gameKey: "paint-arena", browser: true }));
    expect(server).toEqual({ sessionId: 901, url: URL_WSS, host: "203.0.113.10", port: 8100 });

    const create = calls[0]!;
    expect(create.method).toBe("POST");
    expect(create.url).toBe(`${BASE}/credits/sessions`);
    expect(create.body).toEqual({
      gameTypeConfigKey: "paint-arena",
      region: "AUTO",
      playerIps: ["198.51.100.7", "2001:db8::42"],
      friendlyName: "Match m-7",
      environmentVariables: { "--match-ticket": "t-secret" },
      idleTimeoutMinutes: 10,
      scheduledEndTime: "2026-12-05T12:00:00.000Z",
      autoDestroyOnProcessExit: true
    });
    // Pending → Active without a port → port → URL.
    expect(calls.filter((c) => c.method === "GET")).toHaveLength(3);

    expect(await endMatch(sv, server.sessionId)).toBe(0.54);
    expect(calls.at(-1)).toMatchObject({ method: "POST", url: `${BASE}/credits/sessions/901/stop` });
  });

  it("a native game: returns once the port is known, with url null", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const { fetch } = api({ urlAfterReads: null });
    const server = await settle(serverForMatch(client(fetch), match, { gameKey: "paint-arena" }));
    expect(server).toEqual({ sessionId: 901, url: null, host: "203.0.113.10", port: 8100 });
  });

  it("claims from the pool first (once more after busy), with the match's ticket and safety stops", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.setSystemTime(new Date("2026-12-05T10:00:00Z"));
    const busy: Reply = { status: 409, body: { name: "CONFLICT", message: "Pool claim is busy — retry" } };
    const { fetch, calls } = api({ claim: [busy] });
    const server = await settle(serverForMatch(client(fetch), match, { gameKey: "paint-arena", poolId: 12, browser: true }));
    expect(server.sessionId).toBe(902);
    const claimCalls = calls.filter((c) => c.url.endsWith("/claim"));
    expect(claimCalls).toHaveLength(2);
    expect(claimCalls[0]!.body).toEqual({
      friendlyName: "Match m-7",
      argOverrides: { "--match-ticket": "t-secret" },
      idleTimeoutMinutes: 10,
      scheduledEndTime: "2026-12-05T12:00:00.000Z",
      autoDestroyOnProcessExit: true
    });
    // The second try, a second later, with the same settings.
    expect(claimCalls[1]!.body).toMatchObject({ argOverrides: { "--match-ticket": "t-secret" }, scheduledEndTime: "2026-12-05T12:00:01.000Z" });
    expect(calls.some((c) => c.url === `${BASE}/credits/sessions`)).toBe(false);
  });

  it("falls back to a new session when the pool has no idle server", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const none: Reply = { status: 409, body: { name: "CONFLICT", message: "No warm server available in this pool" } };
    const { fetch, calls } = api({ claim: [none] });
    const server = await settle(serverForMatch(client(fetch), match, { gameKey: "paint-arena", poolId: 12, browser: true }));
    expect(server.sessionId).toBe(901);
    expect(calls.filter((c) => c.url.endsWith("/claim"))).toHaveLength(1);
    expect(calls.filter((c) => c.url === `${BASE}/credits/sessions`)).toHaveLength(1);
  });

  it("a real claim failure is thrown, not hidden by the fallback", async () => {
    const forbidden: Reply = { status: 403, body: { name: "FORBIDDEN", message: "Missing org:manage_pools" } };
    const { fetch, calls } = api({ claim: [forbidden] });
    await expect(serverForMatch(client(fetch), match, { gameKey: "paint-arena", poolId: 12 })).rejects.toMatchObject({ status: 403 });
    expect(calls).toHaveLength(1);
  });

  it("a browser game whose server never gets a URL ends in wait_timeout", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const { fetch } = api({ urlAfterReads: null });
    const err = await settle(serverForMatch(client(fetch), match, { gameKey: "paint-arena", browser: true, timeoutMs: 30_000 }).catch((e: unknown) => e));
    expect(err).toBeInstanceOf(SessionWaitError);
    expect(err).toMatchObject({ code: "wait_timeout", sessionId: 901 });
  });
});

describe("examples/match-server.ts nearestPool", () => {
  const pools = [
    { id: 1, name: "other game", gameTypeConfigId: 8, region: "NYC3", status: "active", provisioningMode: "live" },
    { id: 2, name: "paused", gameTypeConfigId: 9, region: "NYC3", status: "paused", provisioningMode: "live" },
    { id: 3, name: "simulated", gameTypeConfigId: 9, region: "NYC3", status: "active", provisioningMode: "dry_run" },
    { id: 4, name: "Toronto", gameTypeConfigId: 9, region: "TOR1", status: "active", provisioningMode: "live" },
    { id: 5, name: "Frankfurt", gameTypeConfigId: 9, region: "FRA1", status: "active", provisioningMode: "live" }
  ];
  const ranking = (slugs: string[]) => ({ regions: slugs.map((slug) => ({ slug, name: slug })), basis: "players", playersLocated: 2 });
  const route = (slugs: string[]) =>
    mockFetch((req) => (req.url.endsWith("/regions/nearest") ? { status: 200, body: ranking(slugs) } : { status: 200, body: pools }));

  it("picks the usable pool of the game in the best-ranked region that has one", async () => {
    const { fetch, calls } = route(["NYC3", "TOR1", "FRA1"]);
    await expect(nearestPool(client(fetch), 9, match.playerIps)).resolves.toMatchObject({ id: 4 });
    expect(calls.find((c) => c.url.endsWith("/regions/nearest"))?.body).toEqual({ playerIps: match.playerIps });
  });

  it("null when none of the game's pools is in the 3 best regions", async () => {
    const { fetch } = route(["NYC3", "NYC1", "TOR1", "FRA1"]);
    await expect(nearestPool(client(fetch), 9, match.playerIps)).resolves.toMatchObject({ id: 4 });
    const far = route(["SFO3", "SFO2", "LAX1", "FRA1"]);
    await expect(nearestPool(client(far.fetch), 9, match.playerIps)).resolves.toBeNull();
  });

  describe("a pool whose region is an area", () => {
    const areaPools = [
      { id: 6, name: "US East (area)", gameTypeConfigId: 9, region: "us-east", status: "active", provisioningMode: "live" },
      { id: 7, name: "Europe (area), other game", gameTypeConfigId: 8, region: "europe", status: "active", provisioningMode: "live" },
      { id: 8, name: "Frankfurt", gameTypeConfigId: 9, region: "FRA1", status: "active", provisioningMode: "live" }
    ];
    const AREA: Record<string, string> = { NYC3: "us-east", TOR1: "us-east", FRA1: "europe", AMS3: "europe", SFO3: "us-west" };
    const ranked = (slugs: string[]) => ({ regions: slugs.map((slug) => ({ slug, name: slug, area: AREA[slug] ?? null })), basis: "players", playersLocated: 2 });
    const routeWith = (list: object[], slugs: string[]) =>
      mockFetch((req) => (req.url.endsWith("/regions/nearest") ? { status: 200, body: ranked(slugs) } : { status: 200, body: list }));

    it("covers each region of its area: the best-ranked region's area pool is taken", async () => {
      const { fetch } = routeWith(areaPools, ["TOR1", "FRA1"]);
      await expect(nearestPool(client(fetch), 9, match.playerIps)).resolves.toMatchObject({ id: 6 });
    });

    it("a pool in the region itself comes before the area pool covering it", async () => {
      const { fetch } = routeWith([...areaPools, { id: 9, name: "Toronto", gameTypeConfigId: 9, region: "TOR1", status: "active", provisioningMode: "live" }], ["TOR1"]);
      await expect(nearestPool(client(fetch), 9, match.playerIps)).resolves.toMatchObject({ id: 9 });
    });

    it("only the game's own area pools, and none for a region outside every area", async () => {
      const europe = routeWith(areaPools, ["AMS3", "FRA1"]);
      await expect(nearestPool(client(europe.fetch), 9, match.playerIps)).resolves.toMatchObject({ id: 8 }); // pool 7 is another game's
      const none = routeWith(areaPools, ["VJNB", "SFO3"]);
      await expect(nearestPool(client(none.fetch), 9, match.playerIps)).resolves.toBeNull();
    });
  });
});
