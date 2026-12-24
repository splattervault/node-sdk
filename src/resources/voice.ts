import { type HttpClient, type RequestOptions } from "../core/http.js";
import type {
  VoiceBatchAnswer,
  VoiceBatchOp,
  VoiceGrantRequest,
  VoiceGrantResponse,
  VoiceKickRequest,
  VoiceKickResult,
  VoiceMuteRequest,
  VoiceMuteResult,
  VoiceParticipantUpdate,
  VoiceParticipantUpdated,
  VoiceRevokeResult
} from "../types.js";

const PARTICIPANT_ID = /^[0-9a-f]{16}$/;
const MAX_BATCH_OPS = 64;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isEntries = (v: unknown): boolean => Array.isArray(v) && v.every((x) => isObject(x) && typeof x.ok === "boolean");
const isStrings = (v: unknown): boolean => Array.isArray(v) && v.every((x) => typeof x === "string");
/** The shape each voice answer must have (an empty or other 2xx is `invalid_response`, outcome unknown). */
const SHAPES = {
  grant: (v: unknown) => isObject(v) && isEntries(v.grants),
  revoke: (v: unknown) => isObject(v) && typeof v.revoked === "number",
  mute: (v: unknown) => isObject(v) && typeof v.participantId === "string" && isStrings(v.mutedScopes),
  kick: (v: unknown) => isObject(v) && typeof v.participantId === "string" && v.kicked === true,
  update: (v: unknown) => isObject(v) && typeof v.participantId === "string" && typeof v.ver === "number" && Array.isArray(v.channels),
  batch: (v: unknown) => isObject(v) && isEntries(v.results)
};

function checkId(name: string, value: unknown): void {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) throw new TypeError(`${name} must be a positive integer`);
}

function check(orgId: unknown, sessionId: unknown, participantId?: unknown): void {
  checkId("orgId", orgId);
  checkId("sessionId", sessionId);
  if (participantId !== undefined && (typeof participantId !== "string" || !PARTICIPANT_ID.test(participantId))) {
    throw new TypeError("participantId must be 16 lower-case hex characters (the participantId a grant answered with)");
  }
}

/**
 * Voice chat for a live session of a game your organization owns: grant voice keys to your players, then change them
 * while the match runs. Today players can join voice only from Unity games on Meta Quest (the voice package com.splattervault.sdk.voice is a pilot); there is no PC, phone, browser or Unreal player client yet. The server calls work for every game. Server side only, with an organization API key: on your own backend or an always-on server,
 * never on a match room and never in a game client or browser. A player's client gets only its own grant.
 * A refused op of {@link Voice.batch} does not throw: read each entry of `results`.
 *
 * `grant`, `revoke`, `kick` and `batch` are never sent again by the SDK. When one fails without a clear answer (no
 * answer, a 500, 502 or 504, a 2xx that is not JSON or empty, an abort while sending), the error has `outcomeUnknown`
 * true: it may have been applied, so send it again yourself: a new grant replaces the old one for the same player (but
 * lifts a kick); for `kick` and `revoke` a 404 `participant_not_found` on the repeat means it is done. A 429
 * (`rate_limited`) proves nothing was applied; wait `retryAfter` seconds (60 when it is null) and send it again.
 *
 * With default voice settings a grant needs each player's device public key (`devicePublicKey`, made by the player's
 * own client); without it that player comes back `ok: false` with `device_key_required`.
 */
export class Voice {
  /** @internal */
  constructor(private readonly http: HttpClient) {}

  /**
   * Grants voice keys for up to 64 players of a session (each needs the player's `devicePublicKey` with default voice settings). `scopes` are stored with the grant and limit the player for its whole life: left out or empty means every room the game allows. One result per player, in order: a refused player (for
   * example `spectators_full`) comes back as `{ ok: false, ... }` and does not fail the others. Not retried by the SDK.
   * @see POST /organizations/{orgId}/voice/sessions/{sessionId}/grants (`voice.grant`)
   */
  async grant(orgId: number, sessionId: number, request: VoiceGrantRequest, options?: RequestOptions): Promise<VoiceGrantResponse> {
    check(orgId, sessionId);
    return this.http.call("voice.grant", { path: { orgId, sessionId }, body: request, options, shape: SHAPES.grant });
  }

  /**
   * Revokes a player's live grants. Not retried by the SDK.
   * @see DELETE /organizations/{orgId}/voice/sessions/{sessionId}/participants/{participantId} (`voice.revoke`)
   */
  async revoke(orgId: number, sessionId: number, participantId: string, options?: RequestOptions): Promise<VoiceRevokeResult> {
    check(orgId, sessionId, participantId);
    return this.http.call("voice.revoke", { path: { orgId, sessionId, participantId }, options, shape: SHAPES.revoke });
  }

  /**
   * Server-mutes a player in the given rooms (`scopes`), or in every room when omitted. Repeating it changes nothing,
   * so the SDK retries it.
   * @see POST /organizations/{orgId}/voice/sessions/{sessionId}/participants/{participantId}/mute (`voice.mute`)
   */
  async mute(orgId: number, sessionId: number, participantId: string, request?: VoiceMuteRequest, options?: RequestOptions): Promise<VoiceMuteResult> {
    check(orgId, sessionId, participantId);
    return this.http.call("voice.mute", { path: { orgId, sessionId, participantId }, body: request ?? {}, options, shape: SHAPES.mute });
  }

  /**
   * Lifts a server mute in the given rooms, or in every room when omitted.
   * @see POST /organizations/{orgId}/voice/sessions/{sessionId}/participants/{participantId}/unmute (`voice.unmute`)
   */
  async unmute(orgId: number, sessionId: number, participantId: string, request?: VoiceMuteRequest, options?: RequestOptions): Promise<VoiceMuteResult> {
    check(orgId, sessionId, participantId);
    return this.http.call("voice.unmute", { path: { orgId, sessionId, participantId }, body: request ?? {}, options, shape: SHAPES.mute });
  }

  /**
   * Removes a player from the session's voice and revokes their key. Not retried by the SDK.
   * @see POST /organizations/{orgId}/voice/sessions/{sessionId}/participants/{participantId}/kick (`voice.kick`)
   */
  async kick(orgId: number, sessionId: number, participantId: string, request?: VoiceKickRequest, options?: RequestOptions): Promise<VoiceKickResult> {
    check(orgId, sessionId, participantId);
    return this.http.call("voice.kick", { path: { orgId, sessionId, participantId }, body: request ?? {}, options, shape: SHAPES.kick });
  }

  /**
   * Changes a player's team, observer flag or channel rights in place, without a new key. Give at least one field;
   * `team: null` clears the team and `channels: null` clears the stored rights and goes back to the scopes the grant was
   * given. `channels` only work inside those scopes (`no_voice_channels` when nothing is left); only a new grant opens
   * more rooms. A spectator's team cannot be changed.
   * The answer's `channels` are the rights the player's next token carries now (after the game's voice settings), not
   * the rights you stored.
   * @see PATCH /organizations/{orgId}/voice/sessions/{sessionId}/participants/{participantId} (`voice.updateParticipant`)
   */
  async update(orgId: number, sessionId: number, participantId: string, changes: VoiceParticipantUpdate, options?: RequestOptions): Promise<VoiceParticipantUpdated> {
    check(orgId, sessionId, participantId);
    return this.http.call("voice.updateParticipant", { path: { orgId, sessionId, participantId }, body: changes, options, shape: SHAPES.update });
  }

  /**
   * Applies 1 to 64 changes in order (`mute`, `unmute`, `kick` or `update`; there is no `revoke` op). A refused op is
   * an entry `{ ok: false, error: { code, message } }` in `results` and does not stop the others; an op without a
   * string `participantId` or with an unknown `op` fails the whole call. The SDK does not check an op's `participantId`
   * format: a malformed one is that op's `invalid_participant_id`. Not retried by the SDK.
   * @see POST /organizations/{orgId}/voice/sessions/{sessionId}/participants/batch (`voice.batch`)
   */
  async batch(orgId: number, sessionId: number, ops: VoiceBatchOp[], options?: RequestOptions): Promise<VoiceBatchAnswer> {
    check(orgId, sessionId);
    if (!Array.isArray(ops) || ops.length < 1 || ops.length > MAX_BATCH_OPS) throw new TypeError(`ops must be an array of 1 to ${MAX_BATCH_OPS} changes`);
    return this.http.call("voice.batch", { path: { orgId, sessionId }, body: { ops }, options, shape: SHAPES.batch });
  }
}
