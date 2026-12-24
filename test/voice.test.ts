import { describe, expect, it } from "vitest";

import { SplatterVault, type VoiceBatchOp } from "../src/index.js";
import { grantMatchVoice } from "../examples/voice-match-server.js";
import { BASE, KEY, mockFetch, type Reply } from "./helpers/mockFetch.js";

const P1 = "0123456789abcdef";
const P2 = "fedcba9876543210";
const client = (fetch: ReturnType<typeof mockFetch>["fetch"]) => new SplatterVault({ apiKey: KEY, baseUrl: BASE, fetch, retry: { baseDelayMs: 0, maxDelayMs: 0 } });
const ok = (body: unknown): Reply => ({ status: 200, body });

describe("sv.voice", () => {
  it("refuses a malformed participantId before sending", async () => {
    const { fetch, calls } = mockFetch(ok({}));
    const sv = client(fetch);
    for (const bad of ["0123456789ABCDEF", "0123456789abcde", "0123456789abcdef0", "../x", "", "batch"]) {
      await expect(sv.voice.kick(7, 4211, bad)).rejects.toThrow(TypeError);
      await expect(sv.voice.revoke(7, 4211, bad)).rejects.toThrow(TypeError);
      await expect(sv.voice.mute(7, 4211, bad)).rejects.toThrow(TypeError);
      await expect(sv.voice.unmute(7, 4211, bad)).rejects.toThrow(TypeError);
      await expect(sv.voice.update(7, 4211, bad, { observer: true })).rejects.toThrow(TypeError);
    }
    expect(calls).toHaveLength(0);
  });

  it("reads a voice refusal's code from errors[0].code", async () => {
    const { fetch } = mockFetch({ status: 400, body: { name: "BAD_REQUEST", message: "At most 64 ops", status: 400, errors: [{ code: "too_many_ops" }] } });
    const err = (await client(fetch).voice.batch(7, 4211, [{ participantId: P1, op: "mute" }]).catch((e: unknown) => e)) as { code: string; errorName: string };
    expect(err.code).toBe("too_many_ops");
    expect(err.errorName).toBe("BAD_REQUEST");
  });

  it("hands back a batch's failed ops without throwing, in order", async () => {
    const results = [
      { participantId: P1, ok: true, result: { participantId: P1, kicked: true } },
      { participantId: P2, ok: false, error: { code: "participant_not_found", message: "gone" } }
    ];
    const { fetch } = mockFetch(ok({ results }));
    const ans = await client(fetch).voice.batch(7, 4211, [{ participantId: P1, op: "kick" }, { participantId: P2, op: "mute" }]);
    expect(ans.results).toEqual(results);
  });

  it("re-sends mute, unmute and update after a 502; never grant, revoke, kick or batch", async () => {
    const resent: [string, (sv: SplatterVault) => Promise<unknown>, unknown][] = [
      ["mute", (sv) => sv.voice.mute(7, 4211, P1), { participantId: P1, mutedScopes: ["session", "team"] }],
      ["unmute", (sv) => sv.voice.unmute(7, 4211, P1), { participantId: P1, mutedScopes: [] }],
      ["update", (sv) => sv.voice.update(7, 4211, P1, { observer: true }), { participantId: P1, ver: 2, team: null, observer: true, channels: [] }]
    ];
    for (const [name, call, answer] of resent) {
      const { fetch, calls } = mockFetch({ status: 502 }, ok(answer));
      await expect(call(client(fetch)), name).resolves.toEqual(answer);
      expect(calls, name).toHaveLength(2);
    }
    const once: [string, (sv: SplatterVault) => Promise<unknown>][] = [
      ["grant", (sv) => sv.voice.grant(7, 4211, { players: [{ externalId: "p1", displayName: "Ann" }] })],
      ["revoke", (sv) => sv.voice.revoke(7, 4211, P1)],
      ["kick", (sv) => sv.voice.kick(7, 4211, P1)],
      ["batch", (sv) => sv.voice.batch(7, 4211, [{ participantId: P1, op: "kick" }])]
    ];
    for (const [name, call] of once) {
      const { fetch, calls } = mockFetch({ status: 502 }, ok({}));
      const err = (await call(client(fetch)).catch((e: unknown) => e)) as { outcomeUnknown?: boolean };
      expect(err.outcomeUnknown, name).toBe(true);
      expect(calls, name).toHaveLength(1);
    }
  });

  it("refuses an ops list of 0 or 65 entries, and a non-positive orgId or sessionId", async () => {
    const { fetch, calls } = mockFetch(ok({ results: [] }));
    const sv = client(fetch);
    const op: VoiceBatchOp = { participantId: P1, op: "mute" };
    await expect(sv.voice.batch(7, 4211, [])).rejects.toThrow(TypeError);
    await expect(sv.voice.batch(7, 4211, Array.from({ length: 65 }, () => op))).rejects.toThrow(TypeError);
    await expect(sv.voice.batch(7, 4211, "x" as unknown as VoiceBatchOp[])).rejects.toThrow(TypeError);
    for (const bad of [0, -1, 1.5, Number.NaN, 2 ** 60, "7" as unknown as number]) {
      await expect(sv.voice.grant(bad, 4211, { players: [] })).rejects.toThrow(TypeError);
      await expect(sv.voice.kick(7, bad, P1)).rejects.toThrow(TypeError);
    }
    expect(calls).toHaveLength(0);
    await expect(sv.voice.batch(7, 4211, Array.from({ length: 64 }, () => op))).resolves.toEqual({ results: [] });
    expect(calls).toHaveLength(1);
  });
  it("sends channels: null as null, and leaves out a field it was not given", async () => {
    const { fetch, calls } = mockFetch(ok({ participantId: P1, ver: 3, team: null, observer: false, channels: [] }));
    const sv = client(fetch);
    await sv.voice.update(7, 4211, P1, { channels: null });
    await sv.voice.update(7, 4211, P1, { team: null, observer: undefined, channels: undefined });
    await sv.voice.update(7, 4211, P1, { observer: false });
    expect(calls.map((c) => c.rawBody)).toEqual(['{"channels":null}', '{"team":null}', '{"observer":false}']);
  });

  it("sends a spectator of null as null (the API reads it as not sent)", async () => {
    const { fetch, calls } = mockFetch(ok({ sessionId: 4211, trustLevel: "studio", grants: [] }));
    await client(fetch).voice.grant(7, 4211, { players: [{ externalId: "p1", displayName: "Ann", spectator: null }] });
    expect(calls[0]?.rawBody).toBe('{"players":[{"externalId":"p1","displayName":"Ann","spectator":null}]}');
  });

  it("never sends grant, revoke, kick or batch again after a 429 or a connection reset, and says when the outcome is unknown", async () => {
    const calls429: [string, (sv: SplatterVault) => Promise<unknown>][] = [
      ["grant", (sv) => sv.voice.grant(7, 4211, { players: [{ externalId: "p1", displayName: "Ann" }] })],
      ["revoke", (sv) => sv.voice.revoke(7, 4211, P1)],
      ["kick", (sv) => sv.voice.kick(7, 4211, P1)],
      ["batch", (sv) => sv.voice.batch(7, 4211, [{ participantId: P1, op: "kick" }])]
    ];
    for (const [name, call] of calls429) {
      const limited = mockFetch({ status: 429, headers: { "retry-after": "7" }, body: { name: "TOO_MANY_REQUESTS", message: "slow down", status: 429, errors: [{ code: "rate_limited" }] } }, ok({}));
      const refused = (await call(client(limited.fetch)).catch((e: unknown) => e)) as { code: string; status: number; retryAfter: number; outcomeUnknown: boolean };
      expect(refused, name).toMatchObject({ status: 429, code: "rate_limited", retryAfter: 7, outcomeUnknown: false });
      expect(limited.calls, name).toHaveLength(1);

      const reset = mockFetch(new TypeError("fetch failed: ECONNRESET"), ok({}));
      const lost = (await call(client(reset.fetch)).catch((e: unknown) => e)) as { code: string; outcomeUnknown: boolean };
      expect(lost, name).toMatchObject({ code: "network_error", outcomeUnknown: true });
      expect(reset.calls, name).toHaveLength(1);
    }
  });

  it("re-sends mute, unmute and update after a 429 or a connection reset", async () => {
    const muted = { participantId: P1, mutedScopes: [] };
    const updated = { participantId: P1, ver: 1, team: null, observer: true, channels: [] };
    for (const [name, call, answer] of [
      ["mute", (sv: SplatterVault) => sv.voice.mute(7, 4211, P1), muted],
      ["unmute", (sv: SplatterVault) => sv.voice.unmute(7, 4211, P1), muted],
      ["update", (sv: SplatterVault) => sv.voice.update(7, 4211, P1, { observer: true }), updated]
    ] as const) {
      for (const first of [{ status: 429, headers: { "retry-after": "0" }, body: { name: "TOO_MANY_REQUESTS", message: "x", status: 429, errors: [{ code: "rate_limited" }] } }, new TypeError("fetch failed")]) {
        const { fetch, calls } = mockFetch(first, ok(answer));
        await expect(call(client(fetch)), name).resolves.toEqual(answer);
        expect(calls, name).toHaveLength(2);
      }
    }
  });

  it("says the outcome is unknown when a never-resent write gets a 2xx that is not JSON", async () => {
    for (const call of [
      (sv: SplatterVault) => sv.voice.grant(7, 4211, { players: [{ externalId: "p1", displayName: "Ann" }] }),
      (sv: SplatterVault) => sv.voice.revoke(7, 4211, P1),
      (sv: SplatterVault) => sv.voice.kick(7, 4211, P1),
      (sv: SplatterVault) => sv.voice.batch(7, 4211, [{ participantId: P1, op: "kick" }])
    ]) {
      const { fetch, calls } = mockFetch({ status: 200, text: "<html>captive portal</html>" });
      const err = (await call(client(fetch)).catch((e: unknown) => e)) as { code: string; status: number; outcomeUnknown: boolean };
      expect(err).toMatchObject({ code: "invalid_response", status: 200, outcomeUnknown: true });
      expect(calls).toHaveLength(1);
    }
  });

  it("does not check the participantId inside a batch op: the API answers that op", async () => {
    const results = [{ participantId: "NOPE", ok: false, error: { code: "invalid_participant_id", message: "participantId must be 16 hex characters" } }];
    const { fetch, calls } = mockFetch(ok({ results }));
    const ans = await client(fetch).voice.batch(7, 4211, [{ participantId: "NOPE", op: "mute" }]);
    expect(calls).toHaveLength(1);
    expect(ans.results).toEqual(results);
  });

  it("an empty or wrong-shaped 2xx is invalid_response: outcome unknown on a write, never undefined or a wrong value", async () => {
    const calls: [string, (sv: SplatterVault) => Promise<unknown>][] = [
      ["grant", (sv) => sv.voice.grant(7, 4211, { players: [{ externalId: "p1", displayName: "Ann" }] })],
      ["revoke", (sv) => sv.voice.revoke(7, 4211, P1)],
      ["mute", (sv) => sv.voice.mute(7, 4211, P1)],
      ["unmute", (sv) => sv.voice.unmute(7, 4211, P1)],
      ["kick", (sv) => sv.voice.kick(7, 4211, P1)],
      ["update", (sv) => sv.voice.update(7, 4211, P1, { observer: true })],
      ["batch", (sv) => sv.voice.batch(7, 4211, [{ participantId: P1, op: "kick" }])]
    ];
    for (const [name, call] of calls) {
      for (const reply of [{ status: 200 }, { status: 200, body: { grants: [null], results: [null] } }, { status: 200, body: { grants: [{}], results: [1] } }, { status: 200, body: {} }, { status: 200, body: [] }, { status: 200, body: null }, { status: 204 }]) {
        const { fetch } = mockFetch(reply);
        const err = (await call(client(fetch)).catch((e: unknown) => e)) as { code: string; outcomeUnknown: boolean };
        expect(err, `${name} ${JSON.stringify(reply)}`).toMatchObject({ code: "invalid_response", outcomeUnknown: true });
      }
    }
  });

  it("sends an empty scopes list as given (the API refuses it) and leaves scopes out for every room", async () => {
    const { fetch, calls } = mockFetch(ok({ participantId: P1, mutedScopes: [] }));
    const sv = client(fetch);
    await sv.voice.mute(7, 4211, P1);
    await sv.voice.unmute(7, 4211, P1, { scopes: [] });
    expect(calls.map((c) => c.rawBody)).toEqual(["{}", '{"scopes":[]}']);
  });

  it("runs the example's own request against default voice settings: a device key is sent per player", async () => {
    const { fetch, calls } = mockFetch(ok({ sessionId: 4211, trustLevel: "studio", grants: [] }));
    await grantMatchVoice(client(fetch), 7, 4211, [
      { externalId: "p1", displayName: "Ann", gameRef: "p1", team: "red", deviceKey: "A".repeat(43) },
      { externalId: "c1", displayName: "Cam", gameRef: "c1", spectator: true, deviceKey: "B".repeat(43) }
    ]);
    const players = (calls[0]?.body as { players: { devicePublicKey?: string }[] }).players;
    expect(players.map((p) => p.devicePublicKey)).toEqual(["A".repeat(43), "B".repeat(43)]);
  });
});
