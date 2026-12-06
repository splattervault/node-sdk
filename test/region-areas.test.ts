// Region areas: regions.areas (GET /regions/areas, public; the API key goes only with a gameKey), a session create's
// region naming an area, requestedArea, the area of each regions.nearest row, and pools whose region is an area.
import { readFileSync } from "node:fs";

import { describe, expect, expectTypeOf, it, vi } from "vitest";

import {
  type CreateCreditSessionRequest,
  type NearestRegion,
  OPERATIONS,
  type RegionArea,
  type RegionAreasAnswer,
  type RegionAreasQuery,
  type RequestOptions,
  type ServerPool,
  type ServerSession,
  SplatterVault,
  SplatterVaultError
} from "../src/index.js";
import { BASE, KEY, mockFetch } from "./helpers/mockFetch.js";

const client = (fetch: ReturnType<typeof mockFetch>["fetch"], maxRetries?: number) =>
  new SplatterVault({ apiKey: KEY, baseUrl: BASE, fetch, retry: { baseDelayMs: 1, maxDelayMs: 1 }, ...(maxRetries === undefined ? {} : { maxRetries }) });

const answer: RegionAreasAnswer = {
  areas: [
    { id: "us-east", label: "US East", regions: ["NYC3", "NYC1", "TOR1", "ATL1"] },
    { id: "europe", label: "Europe", regions: ["FRA1", "AMS3", "LON1"] }
  ]
};

describe("regions.areas", () => {
  it("GET /regions/areas: no options, no query and no API key (a public route)", async () => {
    const { fetch, calls } = mockFetch({ status: 200, body: answer });
    await expect(client(fetch).regions.areas()).resolves.toEqual(answer);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ method: "GET", url: `${BASE}/regions/areas`, body: undefined });
    expect(calls[0]!.headers["x-api-key"]).toBeUndefined();
    expect(calls[0]!.headers["authorization"]).toBeUndefined();
  });

  it("a gameKey goes in the query, with the API key (a private game's own regions)", async () => {
    const { fetch, calls } = mockFetch({ status: 200, body: answer });
    const sv = client(fetch);
    await sv.regions.areas({ gameKey: "my game/2" });
    await sv.regions.areas({ gameKey: "my-game", for: "sessions" });
    expect(calls.map((c) => c.url)).toEqual([`${BASE}/regions/areas?gameKey=my+game%2F2`, `${BASE}/regions/areas?gameKey=my-game&for=sessions`]);
    for (const call of calls) expect(call.headers["x-api-key"]).toBe(KEY);
  });

  it('for: "pools" never sends the API key, gameKey or not', async () => {
    const { fetch, calls } = mockFetch({ status: 200, body: answer });
    const sv = client(fetch);
    await sv.regions.areas({ for: "pools" });
    await sv.regions.areas({ for: "pools", gameKey: "my-game" });
    expect(calls.map((c) => c.url)).toEqual([`${BASE}/regions/areas?for=pools`, `${BASE}/regions/areas?gameKey=my-game&for=pools`]);
    for (const call of calls) expect(call.headers["x-api-key"]).toBeUndefined();
  });

  it("refuses a bad gameKey or for before sending", () => {
    const { fetch, calls } = mockFetch({ status: 200, body: answer });
    const sv = client(fetch);
    expect(() => sv.regions.areas({ gameKey: "" })).toThrow(TypeError);
    expect(() => sv.regions.areas({ gameKey: "  " })).toThrow(TypeError);
    expect(() => sv.regions.areas({ gameKey: 42 as unknown as string })).toThrow(TypeError);
    expect(() => sv.regions.areas({ for: "servers" as "pools" })).toThrow(/for must be "sessions" or "pools"/);
    expect(() => sv.regions.areas("my-game" as unknown as RegionAreasQuery)).toThrow(TypeError);
    expect(() => sv.regions.areas(null as unknown as RegionAreasQuery)).toThrow(TypeError);
    expect(calls).toHaveLength(0);
  });

  it("a lookup: retried after a transient failure (same request, same key), up to maxRetries", async () => {
    const { fetch, calls } = mockFetch(new TypeError("fetch failed"), { status: 503, body: { name: "x", message: "busy" } }, { status: 200, body: answer });
    await expect(client(fetch).regions.areas({ gameKey: "my-game" })).resolves.toEqual(answer);
    expect(OPERATIONS["regions.areas"]).toMatchObject({ method: "GET", path: "/regions/areas", retry: "safe", public: true, keyOptional: true });
    expect("timeoutMs" in OPERATIONS["regions.areas"]).toBe(false); // the client's default, like regions.nearest
    expect(calls).toHaveLength(3);
    for (const call of calls) {
      expect(call.url).toBe(`${BASE}/regions/areas?gameKey=my-game`);
      expect(call.headers["x-api-key"]).toBe(KEY);
    }

    const down = mockFetch({ status: 502, body: { name: "x", message: "down" } });
    const err = await client(down.fetch, 1).regions.areas().catch((e: unknown) => e);
    expect(err).toMatchObject({ status: 502, attempts: 2, outcomeUnknown: false });
    expect(down.calls).toHaveLength(2);
  });

  it("not retried after a 400", async () => {
    const { fetch, calls } = mockFetch({ status: 400, body: { name: "BAD_REQUEST", message: 'for must be "sessions" or "pools"' } });
    const err = await client(fetch).regions.areas({ for: "pools" }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SplatterVaultError);
    expect(err).toMatchObject({ status: 400, errorName: "BAD_REQUEST", attempts: 1 });
    expect(calls).toHaveLength(1);
  });

  it("the rate limiter's 429: no code, retryAfter from X-RateLimit-Reset", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-06T10:00:00Z"));
    try {
      const reset = String(Date.parse("2026-12-06T10:00:30Z") / 1000);
      const { fetch, calls } = mockFetch({
        status: 429,
        body: { success: false, error: "Too many requests. Please try again later." },
        headers: { "x-ratelimit-reset": reset }
      });
      const err = await client(fetch).regions.areas().catch((e: unknown) => e);
      expect(err).toMatchObject({ status: 429, code: null, retryAfter: 30, isTransient: true });
      expect(calls).toHaveLength(1); // 30 s is longer than retry.maxRetryAfterMs (10 s): thrown, for you to schedule
    } finally {
      vi.useRealTimers();
    }
  });

  it("types: the query, the answer, and nothing but an object for options", () => {
    expectTypeOf<RegionAreasQuery>().toEqualTypeOf<{ gameKey?: string; for?: "sessions" | "pools" }>();
    expectTypeOf<RegionArea>().toEqualTypeOf<{ id: string; label: string; regions: string[] }>();
    expectTypeOf<RegionAreasAnswer>().toEqualTypeOf<{ areas: RegionArea[] }>();
    const sv = client(mockFetch({ status: 200, body: answer }).fetch);
    expectTypeOf(sv.regions.areas).returns.resolves.toEqualTypeOf<RegionAreasAnswer>();
    expectTypeOf(sv.regions.areas).parameters.toEqualTypeOf<[options?: RegionAreasQuery, requestOptions?: RequestOptions]>();
  });
});

describe("areas in the session, region and pool types", () => {
  const spec = JSON.parse(readFileSync(new URL("../openapi/studio-api.json", import.meta.url), "utf8")) as {
    components: { schemas: Record<string, { properties?: Record<string, { type?: string; enum?: unknown; nullable?: boolean; items?: { properties?: Record<string, { enum?: unknown; nullable?: boolean }> } }> }> };
  };
  const schemas = spec.components.schemas;

  it("region is any string everywhere (no closed list: new regions and areas may come)", () => {
    for (const [schema, prop] of [
      ["CreateCreditSessionRequest", "region"],
      ["ServerSession", "region"],
      ["ServerSession", "requestedArea"],
      ["ServerPool", "region"],
      ["RegionArea", "id"]
    ] as const) {
      const p = schemas[schema]?.properties?.[prop];
      expect({ schema, prop, type: p?.type, enum: p?.enum }).toEqual({ schema, prop, type: "string", enum: undefined });
    }
    const row = schemas["NearestRegionsAnswer"]?.properties?.["regions"]?.items?.properties?.["area"];
    expect(row).toMatchObject({ nullable: true });
    expect(row?.enum).toBeUndefined();
    expect(schemas["ServerSession"]?.properties?.["requestedArea"]?.nullable).toBe(true);

    expectTypeOf<CreateCreditSessionRequest["region"]>().toEqualTypeOf<string | undefined>();
    expectTypeOf<ServerSession["requestedArea"]>().toEqualTypeOf<string | null | undefined>();
    expectTypeOf<NearestRegion["area"]>().toEqualTypeOf<string | null | undefined>();
    expectTypeOf<ServerPool["region"]>().toEqualTypeOf<string>();
  });

  it("a session create names an area like any region, and answers requestedArea", async () => {
    const session: ServerSession = { id: 4212, status: "Pending", code: "WXYZ", region: "TOR1", requestedArea: "us-east", connection: null };
    const { fetch, calls } = mockFetch({ status: 200, body: session });
    const created = await client(fetch).sessions.create({ gameTypeConfigKey: "my-game", region: "us-east", playerIps: ["198.51.100.23"] });
    expect(calls[0]).toMatchObject({ method: "POST", url: `${BASE}/credits/sessions`, body: { gameTypeConfigKey: "my-game", region: "us-east", playerIps: ["198.51.100.23"] } });
    expect(calls[0]!.headers["x-api-key"]).toBe(KEY);
    expect(created).toMatchObject({ region: "TOR1", requestedArea: "us-east" });
  });

  it("each regions.nearest row has its area (null outside any area)", async () => {
    const ranked = { regions: [{ slug: "TOR1", name: "Toronto 1", area: "us-east" }, { slug: "VJNB", name: "Johannesburg", area: null }], basis: "players", playersLocated: 1 };
    const { fetch } = mockFetch({ status: 200, body: ranked });
    const { regions } = await client(fetch).regions.nearest(["198.51.100.23"]);
    expect(regions.map((r) => r.area)).toEqual(["us-east", null]);
  });
});
