// Today players can join voice only from Unity games on Meta Quest (the voice package com.splattervault.sdk.voice is a pilot); there is no PC, phone, browser or Unreal player client yet. The server calls work for every game.
//
// A match's voice, run from your backend or an always-on server (never from the match room itself): give each player a
// voice grant, then mute, move and kick them while the match runs.
//
// - A game with default voice settings needs each player's DEVICE PUBLIC KEY: the player's own client makes it and
//   your backend passes it on. Unity: `SvVoice.NewDeviceKey()` of the voice package `com.splattervault.sdk.voice`
//   (github.com/splattervault/unity-sdk-voice), a new key for every new grant. Browser: `SvVoice.getDeviceKey()` of the
//   voice client for the web (not published yet), the same stored key every time. After an unknown outcome, grant again
//   with the SAME key. Without a key the player comes back `ok: false` with `device_key_required` (the call answers 200).
// - Each grant is a voice key for one player. Send it to that player's own client (never log it, never share it): the
//   game or browser joins voice with it. A refused player does not fail the others: read every entry.
// - A spectator joins with `spectator: true`. The voice roster carries no spectator flag: your game marks spectators
//   from its own grant list, through the `gameRef` you gave each player.
// - Mute, move and kick act on a `participantId` (16 lower-case hex characters) from the grant answer.
//
//   SV_API_KEY=sv_org_... npx tsx examples/voice-match-server.ts <orgId> <sessionId>
import { pathToFileURL } from "node:url";

import { SplatterVault } from "@splattervault/server";

/** A player of the match, with the device public key their own client made (sent to your backend with the match request). */
export interface MatchPlayer {
  externalId: string;
  displayName: string;
  gameRef: string;
  team?: string;
  spectator?: boolean;
  deviceKey: string;
}

/** Grants voice to the players; returns the participantId of each one that got a key, by externalId. */
export async function grantMatchVoice(sv: SplatterVault, orgId: number, sessionId: number, players: MatchPlayer[]): Promise<Map<string, string>> {
  const { grants } = await sv.voice.grant(orgId, sessionId, {
    players: players.map((p) => ({
      externalId: p.externalId,
      displayName: p.displayName,
      gameRef: p.gameRef,
      team: p.team,
      spectator: p.spectator,
      devicePublicKey: p.deviceKey
    }))
  });
  const ids = new Map<string, string>();
  for (const g of grants) {
    if (!g.ok) {
      // For example device_key_required, invalid_device_key, spectators_full: the others still got theirs.
      console.warn(`no voice for ${g.externalId ?? "?"}: ${g.error}`);
      continue;
    }
    ids.set(g.externalId, g.participantId);
    // Send g.grant to that player's client over your own channel. Keep the key out of logs.
  }
  return ids;
}

export async function runVoiceMatch(sv: SplatterVault, orgId: number, sessionId: number, players: MatchPlayer[]): Promise<void> {
  const ids = await grantMatchVoice(sv, orgId, sessionId, players);
  const [first, second] = players.filter((p) => !p.spectator).map((p) => ids.get(p.externalId));
  if (first === undefined || second === undefined) return;

  // Mute the first player in the team room only.
  await sv.voice.mute(orgId, sessionId, first, { scopes: ["team"] });
  // Move the second to the red team, in place (no new key). A spectator's team cannot be changed.
  await sv.voice.update(orgId, sessionId, second, { team: "red" });
  // Kick both in one call. A refused op comes back as an entry of results; it does not throw.
  const { results } = await sv.voice.batch(orgId, sessionId, [
    { participantId: first, op: "kick", reason: "match over" },
    { participantId: second, op: "kick", reason: "match over" }
  ]);
  for (const r of results) if (!r.ok) console.warn(`${r.participantId}: ${r.error.code}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [orgId, sessionId] = process.argv.slice(2).map(Number);
  if (!orgId || !sessionId) throw new Error("usage: voice-match-server.ts <orgId> <sessionId> (the players' device keys come from your game clients)");
  // Replace these with the players of your match and the keys their clients sent.
  const players: MatchPlayer[] = JSON.parse(process.env.MATCH_PLAYERS ?? "[]");
  await runVoiceMatch(new SplatterVault(), orgId, sessionId, players);
}
