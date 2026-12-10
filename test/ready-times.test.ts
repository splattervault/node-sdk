// Ready times: regions.readyTimes (GET /regions/ready-times, keyed).
import { describe, expect, it } from "vitest";

import { OPERATIONS, type ReadyTimesAnswer, SplatterVault } from "../src/index.js";
import { BASE, KEY, mockFetch } from "./helpers/mockFetch.js";

const client = (fetch: ReturnType<typeof mockFetch>["fetch"]) =>
  new SplatterVault({ apiKey: KEY, baseUrl: BASE, fetch, retry: { baseDelayMs: 1, maxDelayMs: 1 } });

const answer: ReadyTimesAnswer = {
  windowDays: 14,
  minSessions: 5,
  computedAt: "2026-12-09T12:00:00.000Z",
  regions: [
    { region: "NYC3", area: "us-east", enoughData: true, medianSeconds: 12.4, warmMedianSeconds: 9.6, coldMedianSeconds: 66.2, serverWaitingNow: false },
    { region: "VSAO", area: "latam", enoughData: false, medianSeconds: null, warmMedianSeconds: null, coldMedianSeconds: null, serverWaitingNow: false, estimatedSeconds: 210, estimated: true }
  ]
};

describe("regions.readyTimes", () => {
  it("is a keyed, safe GET of /regions/ready-times", () => {
    expect(OPERATIONS["regions.readyTimes"]).toEqual({ method: "GET", path: "/regions/ready-times", retry: "safe" });
  });

  it("GETs with the game named by gameKey, with the API key", async () => {
    const { fetch, calls } = mockFetch({ status: 200, body: answer });
    await expect(client(fetch).regions.readyTimes({ gameKey: "k" })).resolves.toEqual(answer);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ method: "GET", url: `${BASE}/regions/ready-times?gameKey=k` });
    expect(calls[0]!.headers["x-api-key"]).toBe(KEY);
  });

  it("sends the id, size and live=false when given", async () => {
    const { fetch, calls } = mockFetch({ status: 200, body: answer });
    await client(fetch).regions.readyTimes({ gameTypeConfigId: 7, serverSizeId: 3, live: false });
    const url = new URL(calls[0]!.url);
    expect(Object.fromEntries(url.searchParams)).toEqual({ gameTypeConfigId: "7", serverSizeId: "3", live: "false" });
  });

  it("refuses a call that names no game, or both ways of naming it wrongly, before any request", () => {
    const { fetch, calls } = mockFetch({ status: 200, body: answer });
    const r = client(fetch).regions;
    expect(() => r.readyTimes({})).toThrow(TypeError);
    expect(() => r.readyTimes(undefined as never)).toThrow(TypeError);
    expect(() => r.readyTimes({ gameKey: "" })).toThrow(TypeError);
    expect(() => r.readyTimes({ gameTypeConfigId: 0 })).toThrow(TypeError);
    expect(() => r.readyTimes({ gameKey: "k", serverSizeId: 1.5 })).toThrow(TypeError);
    expect(calls).toHaveLength(0);
  });
});
