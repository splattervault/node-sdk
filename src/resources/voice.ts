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
 * while the match runs. Server side only, with an organization API key: on your own backend or an always-on server,
 * never on a match room and never in a game client or browser. A player's client gets only its own grant.
 * A refused op of {@link Voice.batch} does not throw: read each entry of `results`.
 *
 * `grant`, `revoke`, `kick` and `batch` are never sent again by the SDK. When one fails without a clear answer (no
 * answer, a 500, 502 or 504, a 2xx that is not JSON, an abort while sending), the error has `outcomeUnknown` true: it
 * may have been applied, so read the session's voice roster before deciding. A 429 (`rate_limited`) proves nothing was
 * applied; wait `retryAfter` seconds and send it again yourself.
 */
export class Voice {
  /** @internal */
  constructor(private readonly http: HttpClient) {}

  /**
   * Grants voice keys for up to 64 players of a session. One result per player, in order: a refused player (for
   * example `spectators_full`) comes back as `{ ok: false, ... }` and does not fail the others. Not retried by the SDK.
   * @see POST /organizations/{orgId}/voice/sessions/{sessionId}/grants (`voice.grant`)
   */
  async grant(orgId: number, sessionId: number, request: VoiceGrantRequest, options?: RequestOptions): Promise<VoiceGrantResponse> {
    check(orgId, sessionId);
    return this.http.call("voice.grant", { path: { orgId, sessionId }, body: request, options });
  }

  /**
   * Revokes a player's live grants. Not retried by the SDK.
   * @see DELETE /organizations/{orgId}/voice/sessions/{sessionId}/participants/{participantId} (`voice.revoke`)
   */
  async revoke(orgId: number, sessionId: number, participantId: string, options?: RequestOptions): Promise<VoiceRevokeResult> {
    check(orgId, sessionId, participantId);
    return this.http.call("voice.revoke", { path: { orgId, sessionId, participantId }, options });
  }

  /**
   * Server-mutes a player in the given rooms (`scopes`), or in every room when omitted. Repeating it changes nothing,
   * so the SDK retries it.
   * @see POST /organizations/{orgId}/voice/sessions/{sessionId}/participants/{participantId}/mute (`voice.mute`)
   */
  async mute(orgId: number, sessionId: number, participantId: string, request?: VoiceMuteRequest, options?: RequestOptions): Promise<VoiceMuteResult> {
    check(orgId, sessionId, participantId);
    return this.http.call("voice.mute", { path: { orgId, sessionId, participantId }, body: request ?? {}, options });
  }

  /**
   * Lifts a server mute in the given rooms, or in every room when omitted.
   * @see POST /organizations/{orgId}/voice/sessions/{sessionId}/participants/{participantId}/unmute (`voice.unmute`)
   */
  async unmute(orgId: number, sessionId: number, participantId: string, request?: VoiceMuteRequest, options?: RequestOptions): Promise<VoiceMuteResult> {
    check(orgId, sessionId, participantId);
    return this.http.call("voice.unmute", { path: { orgId, sessionId, participantId }, body: request ?? {}, options });
  }

  /**
   * Removes a player from the session's voice and revokes their key. Not retried by the SDK.
   * @see POST /organizations/{orgId}/voice/sessions/{sessionId}/participants/{participantId}/kick (`voice.kick`)
   */
  async kick(orgId: number, sessionId: number, participantId: string, request?: VoiceKickRequest, options?: RequestOptions): Promise<VoiceKickResult> {
    check(orgId, sessionId, participantId);
    return this.http.call("voice.kick", { path: { orgId, sessionId, participantId }, body: request ?? {}, options });
  }

  /**
   * Changes a player's team, observer flag or channel rights in place, without a new key. Give at least one field;
   * `team: null` clears the team and `channels: null` clears the stored rights. A spectator's team cannot be changed.
   * The answer's `channels` are the rights the player's next key carries now (after the game's voice settings), not
   * the rights you stored.
   * @see PATCH /organizations/{orgId}/voice/sessions/{sessionId}/participants/{participantId} (`voice.updateParticipant`)
   */
  async update(orgId: number, sessionId: number, participantId: string, changes: VoiceParticipantUpdate, options?: RequestOptions): Promise<VoiceParticipantUpdated> {
    check(orgId, sessionId, participantId);
    return this.http.call("voice.updateParticipant", { path: { orgId, sessionId, participantId }, body: changes, options });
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
    return this.http.call("voice.batch", { path: { orgId, sessionId }, body: { ops }, options });
  }
}
