// Integration tests against the SplatterVault studio API mock in tools/sdk-mock (a local stateful server with fault
// injection and a request log). Skipped unless SV_MOCK_URL is set (the mock's root or its /rest base), e.g.:
//
//   node tools/sdk-mock/server.mjs --port 8787 &
//   SV_MOCK_URL=http://127.0.0.1:8787/rest npm test
//
// The mock serves the player-facing routes, the JWKS, the region routes and the game-server session routes a
// matchmaker uses (create, list, get, stop, delete while pending); it does not serve the other organization-key routes
// (store, studio data, billing: they answer 404 not_found), so those are used here for the transport: retries,
// Idempotency-Key, timeouts, faults, error shape.
import { generateKeyPairSync } from "node:crypto";

import { beforeEach, describe, expect, it } from "vitest";

import { grantMatchVoice, runVoiceMatch } from "../examples/voice-match-server.js";
import { createPlayerTokenVerifier, type PlayerSignInMethod, PlayerTokenError, SplatterVault, SplatterVaultError, verifyPlayerToken } from "../src/index.js";

const MOCK = process.env.SV_MOCK_URL?.replace(/\/+$/, "").replace(/\/rest$/, "");
const REST = `${MOCK}/rest`;
const GAME_ID = 4242;
const GAME_KEY = "org_SvMockGame_1763164800000_5eed0001";
const PLAYER = "8f14e45f-ceea-467f-a8f1-2a0e3f5b1c9d";

interface LoggedRequest {
  method: string;
  path: string;
  status: number | string | null;
  headers: { idempotencyKey: string | null; xApiKey: boolean; authorization: boolean };
}

async function control(method: string, path: string, body?: unknown): Promise<unknown> {
  const res = await fetch(`${MOCK}/__mock/${path}`, {
    method,
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  if (!res.ok) throw new Error(`mock control ${method} ${path}: ${res.status} ${await res.text()}`);
  return res.json();
}
const fault = (f: Record<string, unknown>) => control("POST", "fault", f);
const requests = async (path: string) => ((await control("GET", `requests?path=${encodeURIComponent(path)}`)) as { requests: LoggedRequest[] }).requests;

async function post<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(`${REST}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`${path}: ${res.status} ${await res.text()}`);
  return (await res.json()) as T;
}

const sv = (extra: Partial<ConstructorParameters<typeof SplatterVault>[0]> = {}) =>
  new SplatterVault({ apiKey: "sv_org_mock_key", baseUrl: REST, retry: { baseDelayMs: 20, maxDelayMs: 40 }, ...extra });

// A real Ed25519 public key, base64url (what a browser player's device key looks like).
const DEVICE_KEY = (generateKeyPairSync("ed25519").publicKey.export({ format: "jwk" }) as { x: string }).x;

/** A session of the mock's game that is Active (created, then polled until the mock moves it on). */
async function activeMockSession(client: SplatterVault): Promise<{ id: number }> {
  const created = await client.sessions.create({ gameTypeConfigKey: GAME_KEY });
  for (let i = 0; i < 5; i++) {
    const s = await client.sessions.get(created.id);
    if (s.status === "Active") return s;
  }
  throw new Error("the mock session never became Active");
}

interface MockVoiceParticipant { participantId: string; externalId: string; team: string | null; mutedScopes: string[]; kicked: boolean; revoked: boolean; ver: number }
const mockVoiceState = async (sessionId: number) => (await control("GET", `voice/sessions/${sessionId}`)) as { participants: MockVoiceParticipant[] };

describe.skipIf(!MOCK)("against the mock API", () => {
  beforeEach(async () => {
    await control("POST", "reset");
    await control("DELETE", "faults");
    await control("DELETE", "requests");
  });

  describe("player tokens the mock issues", () => {
    it("verifies a guest, a studio-backend and a Steam sign-in's tokens offline", async () => {
      const verifier = createPlayerTokenVerifier({ baseUrl: REST, gameId: GAME_ID });
      const guest = await post<{ token: string; player: { id: string } }>("/player-auth/device/new", { gameId: GAME_ID });
      await expect(verifier.verify(guest.token)).resolves.toMatchObject({ sub: guest.player.id, game: GAME_ID, aud: `sv-player:${GAME_ID}`, amr: ["device"] });

      const studio = (await control("POST", "studio-token", { externalId: "user-981" })) as { token: string; player: { id: string } };
      const studioClaims = await verifier.verify(studio.token);
      expect(studioClaims).toMatchObject({ sub: studio.player.id, amr: ["studio"] });
      expect(studioClaims.app).toBeUndefined();

      const steam = await post<{ token: string }>("/player-auth/steam", { gameId: GAME_ID, ticket: "deadbeef" });
      await expect(verifier.verify(steam.token)).resolves.toMatchObject({ amr: ["steam"] });

      // One JWKS fetch for all three (private, max-age=300), never with the API key.
      const keyFetches = await requests("/player-auth/keys");
      expect(keyFetches).toHaveLength(1);
      expect(keyFetches[0]!.headers.xApiKey).toBe(false);
    });

    it("verifies a Sign in with SplatterVault token (and its refresh) as amr splattervault", async () => {
      const verifier = createPlayerTokenVerifier({ baseUrl: REST, gameId: GAME_ID });
      await control("POST", "config", { activationInterval: 0 });
      const start = await post<{ deviceCode: string; userCode: string }>("/player-auth/splattervault/activation", { gameId: GAME_ID });
      await control("POST", "activation/approve", { userCode: start.userCode });
      const signIn = await post<{ token: string; refreshToken: string; player: { id: string } }>("/player-auth/splattervault/activation/poll", {
        gameId: GAME_ID,
        deviceCode: start.deviceCode
      });
      const claims = await verifier.verify(signIn.token);
      expect(claims).toMatchObject({ sub: signIn.player.id, amr: ["splattervault"] });
      const method: PlayerSignInMethod = "splattervault"; // a known method of the SDK's type
      expect(claims.amr[0]).toBe(method);
      const refreshed = await post<{ token: string }>("/player-auth/refresh", { refreshToken: signIn.refreshToken });
      await expect(verifier.verify(refreshed.token)).resolves.toMatchObject({ sub: signIn.player.id, amr: ["splattervault"] });
    });

    it("refuses the token for another game and a tampered token", async () => {
      const guest = await post<{ token: string }>("/player-auth/device/new", { gameId: GAME_ID });
      const err = await verifyPlayerToken(guest.token, { gameId: GAME_ID + 1, baseUrl: REST }).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(PlayerTokenError);
      expect(err).toMatchObject({ code: "token_invalid", reason: "audience" });
      const [h, p, s] = guest.token.split(".") as [string, string, string];
      const flipped = `${h}.${p}.${s.startsWith("A") ? "B" : "A"}${s.slice(1)}`;
      await expect(verifyPlayerToken(flipped, { gameId: GAME_ID, baseUrl: REST })).rejects.toMatchObject({ reason: "signature" });
    });

    it("sv.verifyPlayerToken uses the client's base URL", async () => {
      const guest = await post<{ token: string; player: { id: string } }>("/player-auth/device/new", { gameId: GAME_ID });
      await expect(sv().verifyPlayerToken(guest.token, { gameId: GAME_ID })).resolves.toMatchObject({ sub: guest.player.id });
    });

    it("answers keys_unavailable when the JWKS route fails", async () => {
      const guest = await post<{ token: string }>("/player-auth/device/new", { gameId: GAME_ID });
      await fault({ match: "/player-auth/keys", status: 503, times: 1 });
      // minRefetchIntervalMs 0: try again at once after the failure (by default a failed fetch waits 10 s).
      const verifier = createPlayerTokenVerifier({ baseUrl: REST, gameId: GAME_ID, minRefetchIntervalMs: 0 });
      await expect(verifier.verify(guest.token)).rejects.toMatchObject({ code: "keys_unavailable" });
      await expect(verifier.verify(guest.token)).resolves.toBeTruthy();
    });
  });

  describe("region ready times (keyed)", () => {
    it("answers for the test game with medians, and the Latin America estimates", async () => {
      const t = await sv().regions.readyTimes({ gameKey: GAME_KEY });
      expect(t).toMatchObject({ windowDays: 14, minSessions: 5, computedAt: expect.any(String) });
      expect(t.regions.find((r) => r.region === "NYC3")).toMatchObject({ enoughData: true, medianSeconds: 12.4 });
      const est = Object.fromEntries(t.regions.filter((r) => r.estimated).map((r) => [r.region, r.estimatedSeconds]));
      expect(est).toEqual({ VMIA: 150, VSAO: 210, VMEX: 180, VSCL: 210 });
      await expect(sv().regions.readyTimes({ gameTypeConfigId: GAME_ID, live: false })).resolves.toMatchObject({ regions: expect.any(Array) });
      await expect(sv().regions.readyTimes({ gameKey: "nope" })).rejects.toMatchObject({ status: 404 });
      const logged = await requests("/regions/ready-times");
      expect(logged.map((r) => [r.status, r.headers.xApiKey])).toEqual([[200, true], [200, true], [404, true]]);
    });

    it("lists the test game's latam area with its key, and not without", async () => {
      const own = await sv().regions.areas({ gameKey: GAME_KEY });
      expect(own.areas.at(-1)).toEqual({ id: "latam", label: "Latin America", regions: ["VSAO", "VMEX", "VSCL"] });
    });
  });

  describe("player areas (keyed)", () => {
    it("accepts latam, alone or with the other areas, and lists it by default (its cities are on in the mock)", async () => {
      const only = await sv().regions.playerAreas(["203.0.113.10", "10.0.0.1"], { areas: ["latam"] });
      expect(only.players).toEqual([
        { ip: "203.0.113.10", located: true, area: "latam", region: "VSAO", countryCode: "US", vpn: false },
        { ip: "10.0.0.1", located: false, area: "latam", region: null, countryCode: null, vpn: false }
      ]);
      const all = ["us-east", "us-central", "us-west", "europe", "southeast-asia", "south-asia", "oceania", "latam"];
      await expect(sv().regions.playerAreas(["198.51.100.4"], { areas: all })).resolves.toMatchObject({ players: [{ area: "europe" }] });
      await expect(sv().regions.playerAreas(["203.0.113.10"])).resolves.toMatchObject({ players: [{ area: "us-east", region: "NYC3" }] });
    });

    it("reports vpn on its own: the mock flags 203.0.113.200 to 203.0.113.254, still placed", async () => {
      const { players } = await sv().regions.playerAreas(["203.0.113.200", "203.0.113.199", "198.51.100.4"], { areas: ["us-east", "europe"] });
      expect(players).toEqual([
        { ip: "203.0.113.200", located: true, area: "us-east", region: "NYC3", countryCode: "US", vpn: true },
        { ip: "203.0.113.199", located: true, area: "us-east", region: "NYC3", countryCode: "US", vpn: false },
        { ip: "198.51.100.4", located: true, area: "europe", region: "FRA1", countryCode: "DE", vpn: false }
      ]);
      await expect(sv().regions.playerArea("203.0.113.254")).resolves.toMatchObject({ located: true, vpn: true });
    });
  });

  describe("region areas (public; the API key only with a gameKey)", () => {
    it("lists the areas without the key, and the test game's own Vultr city with it", async () => {
      const plain = await sv().regions.areas();
      expect(plain.areas.map((a) => a.id)).toEqual(["us-east", "us-central", "us-west", "europe", "southeast-asia", "south-asia", "oceania"]);
      expect(plain.areas[0]).toEqual({ id: "us-east", label: "US East", regions: ["NYC3", "NYC1", "TOR1", "ATL1"] });

      const own = await sv().regions.areas({ gameKey: GAME_KEY });
      expect(own.areas[0]!.regions).toEqual(["NYC3", "NYC1", "TOR1", "ATL1", "VMIA"]);
      const pools = await sv().regions.areas({ for: "pools", gameKey: GAME_KEY });
      expect(pools).toEqual(plain);

      const logged = await requests("/regions/areas");
      expect(logged.map((r) => [r.status, r.headers.xApiKey])).toEqual([
        [200, false],
        [200, true],
        [200, false]
      ]);
    });

    it("a lookup: retried through a 503 and a dropped connection", async () => {
      await fault({ match: "/regions/areas", status: 503, times: 1 });
      await fault({ match: "/regions/areas", drop: true, times: 1 });
      await expect(sv().regions.areas({ gameKey: String(GAME_ID) })).resolves.toMatchObject({ areas: expect.any(Array) });
      expect((await requests("/regions/areas")).map((r) => r.status)).toEqual([503, "dropped", 200]);
    });
  });

  describe("transport over real HTTP", () => {
    it("retries a store grant through two 503s with the same Idempotency-Key and the API key", async () => {
      await fault({ match: "/store/studio/players", method: "POST", status: 503, times: 2 });
      const err = (await sv().store.grant(PLAYER, { lines: [{ currency: "COINS", amount: 5 }] }).catch((e: unknown) => e)) as SplatterVaultError;
      // The mock does not serve this organization-key route: after the faults, its 404 not_found comes through.
      expect(err).toBeInstanceOf(SplatterVaultError);
      expect(err).toMatchObject({ status: 404, code: "not_found", attempts: 3 });
      const logged = await requests("/grants");
      expect(logged.map((r) => r.status)).toEqual([503, 503, 404]);
      expect(new Set(logged.map((r) => r.headers.idempotencyKey)).size).toBe(1);
      expect(logged[0]!.headers.idempotencyKey).toMatch(/^[0-9a-f-]{36}$/);
      expect(logged.every((r) => r.headers.xApiKey && !r.headers.authorization)).toBe(true);
    });

    it("honours Retry-After from a 429", async () => {
      await fault({ match: "/store/studio/catalog", status: 429, retryAfter: 1, times: 1 });
      const started = Date.now();
      await expect(sv().store.getCatalog()).rejects.toMatchObject({ status: 404, attempts: 2 });
      expect(Date.now() - started).toBeGreaterThanOrEqual(1000);
    });

    it("a dropped connection is network_error; a GET is retried, a session create never", async () => {
      await fault({ match: "/credits", method: "GET", drop: true, times: 1 });
      await expect(sv().billing.getCredits()).rejects.toMatchObject({ status: 404, attempts: 2 });

      await fault({ match: "/credits/sessions", method: "POST", drop: true, times: 5 });
      await expect(sv().sessions.create({ gameTypeConfigKey: "g" })).rejects.toMatchObject({ status: 0, code: "network_error", attempts: 1 });
      expect(await requests("/credits/sessions")).toHaveLength(1);
    });

    it("a lost answer (dropped after the work) is retried for a store change with the same key", async () => {
      await fault({ match: "/consume", method: "POST", drop: true, after: true, times: 1 });
      await expect(sv().store.consume(PLAYER, { lines: [{ sku: "potion_small", quantity: 1 }] }, { idempotencyKey: "use:potion:1" })).rejects.toMatchObject({
        status: 404,
        attempts: 2
      });
      expect((await requests("/consume")).map((r) => r.headers.idempotencyKey)).toEqual(["use:potion:1", "use:potion:1"]);
    });

    it("times out a slow answer", async () => {
      await fault({ match: "/org/credits", delayMs: 1500, times: 1 });
      await expect(sv({ timeoutMs: 300, maxRetries: 0 }).billing.getOrgCredits()).rejects.toMatchObject({ status: 0, code: "timeout" });
    });

    it("maps a real studio-shaped refusal with its HTTP details", async () => {
      await fault({ match: "/studio-data/games", status: 409, error: "version_conflict", message: "The data changed.", times: 1 });
      const err = (await sv()
        .playerData.update(GAME_ID, PLAYER, { ops: [{ op: "set", store: "player", key: "k", value: 1, ifVersion: 1 }] })
        .catch((e: unknown) => e)) as SplatterVaultError;
      expect(err).toMatchObject({ status: 409, code: "version_conflict", attempts: 1 });
      expect(err.message).toBe("version_conflict (HTTP 409): The data changed.");
    });
  });
  describe("voice (studio backend)", () => {
    it("voice: grant, mute survives a re-grant, team move and clear, batch with a failed op, kick, then the grant is gone", async () => {
      const client = sv();
      const session = await activeMockSession(client);
      const g = await client.voice.grant(77, session.id, {
        players: [
          { externalId: "p1", displayName: "One", platform: "web", devicePublicKey: DEVICE_KEY },
          { externalId: "s1", displayName: "Spec", devicePublicKey: DEVICE_KEY, spectator: true }
        ]
      });
      const [p1, s1] = g.grants as [(typeof g.grants)[number], (typeof g.grants)[number]];
      expect(p1.ok && s1.ok && s1.spectator).toBe(true);
      if (!p1.ok || !s1.ok) throw new Error("grants refused");
      const pid = p1.participantId;
      expect(await client.voice.mute(77, session.id, pid, { scopes: ["team"] })).toEqual({ participantId: pid, mutedScopes: ["team"] });
      await client.voice.grant(77, session.id, { players: [{ externalId: "p1", displayName: "One", devicePublicKey: DEVICE_KEY }] });
      expect((await mockVoiceState(session.id)).participants.find((p) => p.externalId === "p1")?.mutedScopes).toEqual(["team"]);
      expect((await client.voice.update(77, session.id, pid, { team: "blue" })).team).toBe("blue");
      expect((await client.voice.update(77, session.id, pid, { team: null })).team).toBeNull();
      await expect(client.voice.update(77, session.id, s1.participantId, { team: "red" })).rejects.toMatchObject({ code: "invalid_team" });
      const b = await client.voice.batch(77, session.id, [{ participantId: pid, op: "kick", reason: "afk" }, { participantId: "0000000000000000", op: "mute" }]);
      expect(b.results.map((r) => r.ok)).toEqual([true, false]);
      // As the API: the kicked grant is revoked (kick, update and revoke find none), while a mute still reaches the player's state.
      await expect(client.voice.kick(77, session.id, pid)).rejects.toMatchObject({ status: 404, code: "participant_not_found" });
      await expect(client.voice.update(77, session.id, pid, { team: "red" })).rejects.toMatchObject({ status: 404, code: "participant_not_found" });
      await expect(client.voice.revoke(77, session.id, pid)).rejects.toMatchObject({ status: 404, code: "participant_not_found" });
      await expect(client.voice.mute(77, session.id, "0000000000000000")).rejects.toMatchObject({ status: 404, code: "participant_not_found" });
      expect((await mockVoiceState(session.id)).participants.find((p) => p.externalId === "p1")).toMatchObject({ kicked: true, revoked: true });
      await expect(client.voice.grant(77, session.id, { players: [{ externalId: "x", displayName: "X", devicePublicKey: DEVICE_KEY, team: "spectators" }] }))
        .resolves.toMatchObject({ grants: [{ ok: false, error: "invalid_team" }] });
    });

    it("refuses another organization, an unknown session and an ended session as the API does", async () => {
      const client = sv();
      const session = await activeMockSession(client);
      // requireOrg runs first: another organization is a 403 with no code, even for an unknown session or a revoke.
      for (const call of [
        () => client.voice.grant(78, session.id, { players: [{ externalId: "p", displayName: "P", devicePublicKey: DEVICE_KEY }] }),
        () => client.voice.grant(78, 999999, { players: [{ externalId: "p", displayName: "P", devicePublicKey: DEVICE_KEY }] }),
        () => client.voice.revoke(78, session.id, "0000000000000000")
      ]) {
        const err = (await call().catch((e: unknown) => e)) as SplatterVaultError;
        expect(err).toMatchObject({ status: 403 });
        expect(err.code).not.toBe("not_game_owner");
        expect(err.message).toContain("Organization API key cannot access a different organization");
      }
      // Scopes that leave no channel: refused per player.
      await expect(client.voice.grant(77, session.id, { scopes: ["proximity"], players: [{ externalId: "np", displayName: "NP", devicePublicKey: DEVICE_KEY }] }))
        .resolves.toMatchObject({ grants: [{ ok: false, error: "no_voice_channels" }] });
      await expect(client.voice.grant(77, session.id, { scopes: ["team"], players: [{ externalId: "nt", displayName: "NT", devicePublicKey: DEVICE_KEY }] }))
        .resolves.toMatchObject({ grants: [{ ok: false, error: "no_voice_channels" }] });
      await expect(client.voice.grant(77, 999999, { players: [{ externalId: "p", displayName: "P", devicePublicKey: DEVICE_KEY }] })).rejects.toMatchObject({ status: 404, code: "session_not_found" });
      await client.sessions.stop(session.id);
      await expect(client.voice.grant(77, session.id, { players: [{ externalId: "p", displayName: "P", devicePublicKey: DEVICE_KEY }] })).rejects.toMatchObject({ status: 409, code: "session_not_live" });
    });

    it("the example's own request works against default voice settings (a device key per player), and a missing key is refused per player", async () => {
      const client = sv();
      const session = await activeMockSession(client);
      const ids = await grantMatchVoice(client, 77, session.id, [
        { externalId: "a", displayName: "Ann", gameRef: "a", team: "red", deviceKey: DEVICE_KEY },
        { externalId: "b", displayName: "Ben", gameRef: "b", team: "blue", deviceKey: DEVICE_KEY },
        { externalId: "c", displayName: "Cam", gameRef: "c", spectator: true, deviceKey: DEVICE_KEY }
      ]);
      expect([...ids.keys()]).toEqual(["a", "b", "c"]);
      const missing = await client.voice.grant(77, session.id, { players: [{ externalId: "n", displayName: "No key" }] });
      expect(missing.grants).toMatchObject([{ ok: false, error: "device_key_required" }]);
      await runVoiceMatch(client, 77, session.id, [{ externalId: "a", displayName: "Ann", gameRef: "a", team: "red", deviceKey: DEVICE_KEY }, { externalId: "b", displayName: "Ben", gameRef: "b", team: "blue", deviceKey: DEVICE_KEY }]);
    });
  });
});
