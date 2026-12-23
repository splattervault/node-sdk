// A match's voice, run from your backend (never from the match room itself): give each player a voice grant, then mute,
// move and kick them while the match runs.
//
// - Each grant is a voice key for one player. Send it to that player's own client (never log it, never share it): the
//   browser or game joins voice with it. A refused player (such as `spectators_full`) does not fail the others.
// - A spectator joins with `spectator: true`. The voice roster carries no spectator flag: your game marks spectators
//   from its own grant list, through the `gameRef` you gave each player.
// - Mute, move and kick act on a `participantId` (16 lower-case hex characters) from the grant answer.
//
//   SV_API_KEY=sv_org_... npx tsx examples/voice-match-server.ts <orgId> <sessionId>
import { pathToFileURL } from "node:url";

import { SplatterVault } from "@splattervault/server";

export async function runVoiceMatch(sv: SplatterVault, orgId: number, sessionId: number): Promise<void> {
  const { grants } = await sv.voice.grant(orgId, sessionId, {
    players: [
      { externalId: "player-1", displayName: "Ann", gameRef: "p1", team: "red", platform: "web" },
      { externalId: "player-2", displayName: "Ben", gameRef: "p2", team: "blue" },
      { externalId: "caster-1", displayName: "Cam", gameRef: "c1", spectator: true }
    ]
  });

  const ids = new Map<string, string>();
  for (const g of grants) {
    if (!g.ok) {
      console.warn(`no voice for ${g.externalId ?? "?"}: ${g.error}`);
      continue;
    }
    ids.set(g.externalId, g.participantId);
    // Send g.grant to that player's client over your own channel. Keep the key out of logs.
  }
  const ann = ids.get("player-1");
  const ben = ids.get("player-2");
  if (ann === undefined || ben === undefined) return;

  // Mute Ann in the team room only.
  await sv.voice.mute(orgId, sessionId, ann, { scopes: ["team"] });
  // Move Ben to the red team, in place (no new key). A spectator's team cannot be changed.
  await sv.voice.update(orgId, sessionId, ben, { team: "red" });
  // Kick both in one call. A refused op comes back as an entry of results; it does not throw.
  const { results } = await sv.voice.batch(orgId, sessionId, [
    { participantId: ann, op: "kick", reason: "match over" },
    { participantId: ben, op: "kick", reason: "match over" }
  ]);
  for (const r of results) if (!r.ok) console.warn(`${r.participantId}: ${r.error.code}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [orgId, sessionId] = process.argv.slice(2).map(Number);
  if (!orgId || !sessionId) throw new Error("usage: voice-match-server.ts <orgId> <sessionId>");
  await runVoiceMatch(new SplatterVault(), orgId, sessionId);
}
