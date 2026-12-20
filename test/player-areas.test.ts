// Player areas: regions.playerAreas / playerArea (POST /regions/player-areas, keyed).
import { describe, expect, it } from "vitest";

import { MAX_PLAYER_AREA_IPS, OPERATIONS, type PlayerArea, type PlayerAreasAnswer, SplatterVault } from "../src/index.js";
import { BASE, KEY, mockFetch } from "./helpers/mockFetch.js";

const client = (fetch: ReturnType<typeof mockFetch>["fetch"]) =>
  new SplatterVault({ apiKey: KEY, baseUrl: BASE, fetch, retry: { baseDelayMs: 1, maxDelayMs: 1 } });

const answer: PlayerAreasAnswer = {
  players: [
    { ip: "203.0.113.10", located: true, area: "us-east", region: "NYC3", countryCode: "US", vpn: false },
    { ip: "198.51.100.7", located: false, area: "us-east", region: null, countryCode: null, vpn: false }
  ]
};

describe("regions.playerAreas", () => {
  it("is a keyed, safe read of POST /regions/player-areas", () => {
    expect(OPERATIONS["regions.playerAreas"]).toEqual({ method: "POST", path: "/regions/player-areas", retry: "safe", read: true });
    expect(MAX_PLAYER_AREA_IPS).toBe(100);
  });

  it("POSTs playerIps and areas with the API key", async () => {
    const { fetch, calls } = mockFetch({ status: 200, body: answer });
    await expect(client(fetch).regions.playerAreas(["203.0.113.10", "198.51.100.7"], { areas: ["us-east", "europe"] })).resolves.toEqual(answer);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ method: "POST", url: `${BASE}/regions/player-areas`, body: { playerIps: ["203.0.113.10", "198.51.100.7"], areas: ["us-east", "europe"] } });
    expect(calls[0]!.headers["x-api-key"]).toBe(KEY);
  });

  it("leaves areas out of the body when not given", async () => {
    const { fetch, calls } = mockFetch({ status: 200, body: answer });
    await client(fetch).regions.playerAreas(["203.0.113.10"]);
    expect(calls[0]!.body).toEqual({ playerIps: ["203.0.113.10"] });
  });

  it("playerArea returns the one player's row", async () => {
    const { fetch, calls } = mockFetch({ status: 200, body: { players: [answer.players[0]] } });
    const row: PlayerArea = await client(fetch).regions.playerArea("203.0.113.10", { areas: ["us-east"] });
    expect(row).toEqual(answer.players[0]);
    expect(calls[0]!.body).toEqual({ playerIps: ["203.0.113.10"], areas: ["us-east"] });
  });

  it("passes vpn through on its own, whatever located says", async () => {
    const onVpn: PlayerAreasAnswer = {
      players: [
        { ip: "203.0.113.200", located: true, area: "us-east", region: "NYC3", countryCode: "US", vpn: true },
        { ip: "192.0.2.1", located: false, area: "us-east", region: null, countryCode: null, vpn: true }
      ]
    };
    const { fetch } = mockFetch({ status: 200, body: onVpn });
    const { players } = await client(fetch).regions.playerAreas(["203.0.113.200", "192.0.2.1"]);
    expect(players.map((p) => [p.located, p.vpn])).toEqual([[true, true], [false, true]]);
    const { fetch: one } = mockFetch({ status: 200, body: { players: [onVpn.players[0]] } });
    const row: PlayerArea = await client(one).regions.playerArea("203.0.113.200");
    const vpn: boolean = row.vpn;
    expect(vpn).toBe(true);
  });

  it("refuses bad input before sending", () => {
    const { fetch, calls } = mockFetch({ status: 200, body: answer });
    const r = client(fetch).regions;
    expect(() => r.playerAreas("203.0.113.10" as never)).toThrow(TypeError);
    expect(() => r.playerAreas([1 as never])).toThrow(TypeError);
    expect(() => r.playerAreas(["1.2.3.4"], { areas: "us-east" as never })).toThrow(TypeError);
    expect(() => r.playerAreas(["1.2.3.4"], { areas: [3 as never] })).toThrow(TypeError);
    expect(() => r.playerArea(5 as never)).toThrow(TypeError);
    expect(() => r.playerAreas([])).toThrow(RangeError);
    expect(() => r.playerAreas(Array.from({ length: 101 }, () => "1.2.3.4"))).toThrow(RangeError);
    expect(() => r.playerAreas(["1.2.3.4"], { areas: [] })).toThrow(RangeError);
    expect(() => r.playerAreas(["1.2.3.4"], { areas: Array.from({ length: 9 }, () => "us-east") })).toThrow(/areas holds 1 to 8 area ids \(got 9\)/);
    expect(calls).toHaveLength(0);
    expect(() => r.playerAreas(Array.from({ length: 100 }, () => "1.2.3.4"))).not.toThrow();
  });

  it("sends up to 8 areas (every area, latam included)", async () => {
    const { fetch, calls } = mockFetch({ status: 200, body: answer });
    const all = ["us-east", "us-central", "us-west", "europe", "southeast-asia", "south-asia", "oceania", "latam"];
    await client(fetch).regions.playerAreas(["203.0.113.10"], { areas: all });
    expect(calls[0]!.body).toEqual({ playerIps: ["203.0.113.10"], areas: all });
  });

  it("retries a 503 (a safe read)", async () => {
    const { fetch, calls } = mockFetch({ status: 503, body: { message: "busy" } }, { status: 200, body: answer });
    await expect(client(fetch).regions.playerAreas(["203.0.113.10"])).resolves.toEqual(answer);
    expect(calls).toHaveLength(2);
  });
});
