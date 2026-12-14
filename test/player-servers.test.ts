// Player servers: players.connect / connection / servers, and serverIdentity.getKeys.
import { describe, expect, it } from "vitest";

import { OPERATIONS, type PlayerConnectionStatus, SplatterVault, SplatterVaultError } from "../src/index.js";
import { BASE, KEY, mockFetch } from "./helpers/mockFetch.js";

const client = (fetch: ReturnType<typeof mockFetch>["fetch"]) =>
  new SplatterVault({ apiKey: KEY, baseUrl: BASE, fetch, retry: { baseDelayMs: 1, maxDelayMs: 1 } });

const PLAYER = "00000000-0000-4000-8000-000000000000";

describe("operations", () => {
  it("never resends a connect, a start or a stop; reads are safe", () => {
    expect(OPERATIONS["playerServers.connect.start"].retry).toBe("never");
    expect(OPERATIONS["playerServers.connect.exchange"].retry).toBe("never");
    expect(OPERATIONS["playerServers.start"].retry).toBe("never");
    expect(OPERATIONS["playerServers.stop"].retry).toBe("never");
    expect(OPERATIONS["playerServers.connection"].retry).toBe("safe");
    expect(OPERATIONS["playerServers.list"].retry).toBe("safe");
  });
});

describe("players.connect", () => {
  it("start POSTs the link request with the key", async () => {
    const { fetch, calls } = mockFetch({ status: 200, body: { authorizeUrl: "https://x/authorize", expiresIn: 600 } });
    const body = { gameId: 42, playerId: PLAYER, playerDisplayName: "P1", redirectUri: "https://g.example/c", state: "s".repeat(32), suggestedMonthlyLimit: 100 };
    await expect(client(fetch).players.connect.start(body)).resolves.toEqual({ authorizeUrl: "https://x/authorize", expiresIn: 600 });
    expect(calls[0]).toMatchObject({ method: "POST", url: `${BASE}/studio/player-connect`, body });
    expect(calls[0]!.headers["x-api-key"]).toBe(KEY);
  });

  it("exchange POSTs code and redirectUri", async () => {
    const answer = { playerId: PLAYER, connected: true, spending: { enabled: true, monthlyLimit: 500, spentThisMonth: 0, remaining: 500 } };
    const { fetch, calls } = mockFetch({ status: 200, body: answer });
    await expect(client(fetch).players.connect.exchange({ code: "C", redirectUri: "https://g.example/c" })).resolves.toEqual(answer);
    expect(calls[0]).toMatchObject({ method: "POST", url: `${BASE}/studio/player-connect/exchange`, body: { code: "C", redirectUri: "https://g.example/c" } });
  });

  it("does not resend a failed exchange", async () => {
    const { fetch, calls } = mockFetch({ status: 503, body: { error: "off", message: "off" } });
    await expect(client(fetch).players.connect.exchange({ code: "C", redirectUri: "https://g.example/c" })).rejects.toBeInstanceOf(SplatterVaultError);
    expect(calls).toHaveLength(1);
  });

  it("refuses a bad game or player id before sending", () => {
    const { fetch, calls } = mockFetch({ status: 200, body: {} });
    const c = client(fetch).players.connect;
    const ok = { gameId: 1, playerId: PLAYER, playerDisplayName: "P", redirectUri: "https://g.example/c", state: "s".repeat(16) };
    expect(() => c.start({ ...ok, gameId: 0 })).toThrow(TypeError);
    expect(() => c.start({ ...ok, playerId: "" })).toThrow(TypeError);
    expect(calls).toHaveLength(0);
  });
});

describe("players.connection", () => {
  it("GETs the status with gameId and exposes buyUrl and needsCredits", async () => {
    const answer: PlayerConnectionStatus = {
      playerId: PLAYER,
      connected: true,
      spending: { enabled: true, monthlyLimit: 500, spentThisMonth: 10, remaining: 490 },
      canStart: false,
      buyUrl: "https://splattervault.com/buy",
      needsCredits: true
    };
    const { fetch, calls } = mockFetch({ status: 200, body: answer });
    const got = await client(fetch).players.connection(PLAYER, { gameId: 42 });
    expect(got.buyUrl).toBe("https://splattervault.com/buy");
    expect(got.needsCredits).toBe(true);
    expect(calls[0]).toMatchObject({ method: "GET", url: `${BASE}/studio/players/${PLAYER}/connection?gameId=42` });
  });

  it("retries a transient failure (a read)", async () => {
    const { fetch, calls } = mockFetch({ status: 503, body: { error: "off", message: "off" } }, { status: 200, body: { playerId: PLAYER, connected: false } });
    await client(fetch).players.connection(PLAYER, { gameId: 42 });
    expect(calls).toHaveLength(2);
  });

  it("encodes the player id in the path", async () => {
    const { fetch, calls } = mockFetch({ status: 200, body: {} });
    await client(fetch).players.connection("a/b c", { gameId: 1 });
    expect(calls[0]!.url).toBe(`${BASE}/studio/players/a%2Fb%20c/connection?gameId=1`);
  });
});

describe("players.servers", () => {
  it("start POSTs the body under the player", async () => {
    const answer = { id: 9, code: "ABCD", status: "Pending", friendlyName: "L", connection: null };
    const { fetch, calls } = mockFetch({ status: 200, body: answer });
    const body = { gameId: 42, serverSizeId: 7, requestedArea: "us-east", launchArgs: { "--mode": "x" }, idleTimeoutMinutes: 15 };
    await expect(client(fetch).players.servers.start(PLAYER, body)).resolves.toEqual(answer);
    expect(calls[0]).toMatchObject({ method: "POST", url: `${BASE}/studio/players/${PLAYER}/servers`, body });
  });

  it("list GETs with gameId", async () => {
    const { fetch, calls } = mockFetch({ status: 200, body: [{ id: 9, status: "Active", createdAt: "2026-12-13T00:00:00Z" }] });
    const rows = await client(fetch).players.servers.list(PLAYER, { gameId: 42 });
    expect(rows).toHaveLength(1);
    expect(calls[0]).toMatchObject({ method: "GET", url: `${BASE}/studio/players/${PLAYER}/servers?gameId=42` });
  });

  it("stop POSTs to the server's stop path", async () => {
    const { fetch, calls } = mockFetch({ status: 200, body: { id: 9, status: "Not Active" } });
    await expect(client(fetch).players.servers.stop(PLAYER, 9)).resolves.toEqual({ id: 9, status: "Not Active" });
    expect(calls[0]).toMatchObject({ method: "POST", url: `${BASE}/studio/players/${PLAYER}/servers/9/stop` });
    expect(() => client(fetch).players.servers.stop(PLAYER, 0)).toThrow(TypeError);
  });

  it("surfaces insufficient_credits with its buyUrl, and does not resend", async () => {
    const body = { error: "insufficient_credits", message: "Not enough credits", buyUrl: "https://splattervault.com/buy?x=1" };
    const { fetch, calls } = mockFetch({ status: 402, body });
    const err = await client(fetch).players.servers.start(PLAYER, { gameId: 42, serverSizeId: 7 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SplatterVaultError);
    const e = err as SplatterVaultError;
    expect(e.status).toBe(402);
    expect(e.code).toBe("insufficient_credits");
    expect(e.buyUrl).toBe("https://splattervault.com/buy?x=1");
    expect(calls).toHaveLength(1);
  });

  it("buyUrl is null on other errors", async () => {
    const { fetch } = mockFetch({ status: 403, body: { error: "not_connected", message: "No connection" } });
    const e = (await client(fetch).players.servers.start(PLAYER, { gameId: 42, serverSizeId: 7 }).catch((x: unknown) => x)) as SplatterVaultError;
    expect(e.code).toBe("not_connected");
    expect(e.buyUrl).toBeNull();
  });
});
