import { describe, expect, it } from "vitest";

import { SplatterVault, type VoiceBatchOp } from "../src/index.js";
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
    const { fetch, calls } = mockFetch(ok({}));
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
    await expect(sv.voice.batch(7, 4211, Array.from({ length: 64 }, () => op))).resolves.toEqual({});
    expect(calls).toHaveLength(1);
  });
});
