import { type RetryMode } from "./core/retry.js";

export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export interface OperationSpec {
  method: HttpMethod;
  /** The path below the base URL, with `{name}` placeholders, exactly as the API description writes it. */
  path: string;
  retry: RetryMode;
  /** Overrides the client's `timeoutMs` default for this operation (slow operations: imports, server creation). */
  timeoutMs?: number;
  /** A POST that only reads (it never changes anything, so its outcome is never unknown). GETs are reads anyway. */
  read?: true;
  /** A public route (`security: []` in the description): sent WITHOUT the API key, which it does not need. */
  public?: true;
  /**
   * A public route that answers more to a caller with the key (`GET /regions/areas`: a private game's own regions).
   * Sent without the key unless the call asks for it (`withKey`).
   */
  keyOptional?: true;
}

const SLOW = 60_000;
const IMPORT = 120_000;

/**
 * Every operation of the Studio API this SDK calls, by its `operationId`: each one an organization API key may call,
 * and the public ones a studio backend uses (`public`, sent without the key). The contract test checks this table
 * against `openapi/studio-api.json` in both directions.
 */
export const OPERATIONS = {
  // ── Game-server sessions ───────────────────────────────────────────────────────────────────────────────────────
  "sessions.createCredit": { method: "POST", path: "/credits/sessions", retry: "never", timeoutMs: SLOW },
  "sessions.listCredit": { method: "GET", path: "/credits/sessions", retry: "safe" },
  "sessions.stopCredit": { method: "POST", path: "/credits/sessions/{sessionId}/stop", retry: "never", timeoutMs: SLOW },
  "sessions.renameCredit": { method: "PUT", path: "/credits/sessions/{sessionId}/friendly-name", retry: "never" },
  "sessions.rescheduleCredit": { method: "PUT", path: "/credits/sessions/{sessionId}/schedule", retry: "never" },
  "sessions.cancelScheduledCredit": { method: "POST", path: "/credits/sessions/{sessionId}/cancel-schedule", retry: "never" },
  "sessions.createSubscription": { method: "POST", path: "/subscriptions/sessions", retry: "never", timeoutMs: SLOW },
  "sessions.listSubscription": { method: "GET", path: "/subscriptions/sessions", retry: "safe" },
  "sessions.stopSubscription": { method: "POST", path: "/subscriptions/sessions/{sessionId}/stop", retry: "never", timeoutMs: SLOW },
  "sessions.renameSubscription": { method: "PUT", path: "/subscriptions/sessions/{sessionId}/friendly-name", retry: "never" },
  "sessions.rescheduleSubscription": { method: "PUT", path: "/subscriptions/sessions/{sessionId}/schedule", retry: "never" },
  "sessions.cancelScheduledSubscription": {
    method: "POST",
    path: "/subscriptions/sessions/{sessionId}/cancel-schedule",
    retry: "never"
  },
  // "Deletes a session that has not started yet" (Pending or Scheduled, any session type): it removes the server, so
  // a repeat after an unknown outcome is left to the caller, as for stop.
  "sessions.deletePending": { method: "DELETE", path: "/subscriptions/sessions/{sessionId}", retry: "never", timeoutMs: SLOW },
  "sessions.listMine": { method: "GET", path: "/game-sessions/my-sessions", retry: "safe" },
  "sessions.get": { method: "GET", path: "/game-sessions/{id}", retry: "safe" },
  "games.getConfigurableArgs": { method: "GET", path: "/game-types/{id}/configurable-args", retry: "safe" },
  "serverPools.claim": { method: "POST", path: "/server-pools/{id}/claim", retry: "never", timeoutMs: SLOW },
  "serverPools.list": { method: "GET", path: "/server-pools", retry: "safe" },
  // Public (no credential), "Ranks the regions": a lookup only.
  "regions.nearest": { method: "POST", path: "/regions/nearest", retry: "safe", read: true, public: true },
  // Public, "List the region areas"; "for a private game, send your API key (X-API-Key) with gameKey".
  // Keyed (a website session, personal key or org key may call it), "Places players": a lookup only.
  "regions.playerAreas": { method: "POST", path: "/regions/player-areas", retry: "safe", read: true },
  // Keyed (signed-in caller), "Typical time from starting a session ... ready": a lookup only; per-caller, never cached.
  "regions.readyTimes": { method: "GET", path: "/regions/ready-times", retry: "safe" },
  "regions.areas": { method: "GET", path: "/regions/areas", retry: "safe", public: true, keyOptional: true },

  // ── Billing ────────────────────────────────────────────────────────────────────────────────────────────────────
  "billing.getCredits": { method: "GET", path: "/credits", retry: "safe" },
  "billing.getCreditStats": { method: "GET", path: "/credits/stats", retry: "safe" },
  "billing.getKeyOrgCredits": { method: "GET", path: "/org/credits", retry: "safe" },
  "billing.getKeyOrgSubscriptions": { method: "GET", path: "/org/subscription", retry: "safe" },
  "billing.getOrgCredits": { method: "GET", path: "/organizations/{orgId}/credits", retry: "safe" },
  "billing.getOrgSubscription": { method: "GET", path: "/organizations/{orgId}/subscription", retry: "safe" },
  "billing.getSubscriptions": { method: "GET", path: "/subscriptions", retry: "safe" },
  "billing.getUsage": { method: "GET", path: "/subscriptions/usage", retry: "safe" },

  // ── Player sign-in (studio backend) ────────────────────────────────────────────────────────────────────────────
  "playerAuth.studio.signIn": { method: "POST", path: "/player-auth/studio", retry: "never" },
  // "running the same rows again changes nothing"; 503 import_busy: "send the same batch again".
  "playerAuth.studio.importPlayers": { method: "POST", path: "/player-auth/studio/import", retry: "safe", timeoutMs: IMPORT },
  "playerAuth.studio.erasePlayer": { method: "DELETE", path: "/player-auth/studio/players/{playerId}", retry: "never" },

  // ── Player servers (studio backend): a player's own SplatterVault account pays ───────────────────────────────────
  // "The link works once": a second send makes another link, so no retry.
  "playerServers.connect.start": { method: "POST", path: "/studio/player-connect", retry: "never" },
  // "It works once, within 60 seconds": a resend after an unknown outcome would be refused.
  "playerServers.connect.exchange": { method: "POST", path: "/studio/player-connect/exchange", retry: "never" },
  "playerServers.connection": { method: "GET", path: "/studio/players/{playerId}/connection", retry: "safe" },
  "playerServers.start": { method: "POST", path: "/studio/players/{playerId}/servers", retry: "never", timeoutMs: SLOW },
  "playerServers.list": { method: "GET", path: "/studio/players/{playerId}/servers", retry: "safe" },
  "playerServers.stop": { method: "POST", path: "/studio/players/{playerId}/servers/{sessionId}/stop", retry: "never", timeoutMs: SLOW },

  // ── Player data (studio backend) ───────────────────────────────────────────────────────────────────────────────
  // "A lookup only: nobody is created."
  "studioData.resolvePlayers": { method: "POST", path: "/studio-data/games/{gameId}/players/resolve", retry: "safe", read: true },
  "studioData.getPlayerData": { method: "GET", path: "/studio-data/games/{gameId}/players/{playerId}/data", retry: "safe" },
  "studioData.updatePlayerData": { method: "PATCH", path: "/studio-data/games/{gameId}/players/{playerId}/data", retry: "if-version" },
  // 204 "Deleted (or there was nothing)".
  "studioData.clearPlayerData": { method: "DELETE", path: "/studio-data/games/{gameId}/players/{playerId}/data", retry: "safe" },
  "studioData.getPlayersData": { method: "POST", path: "/studio-data/games/{gameId}/data/get", retry: "safe", read: true },
  "studioData.writePlayersData": { method: "POST", path: "/studio-data/games/{gameId}/data/write", retry: "if-version" },
  "studioData.getGameData": { method: "GET", path: "/studio-data/games/{gameId}/game-data", retry: "safe" },
  "studioData.updateGameData": { method: "PATCH", path: "/studio-data/games/{gameId}/game-data", retry: "if-version" },
  // "Re-sending the same rows changes nothing."
  "studioData.importData": { method: "POST", path: "/studio-data/games/{gameId}/import", retry: "safe", timeoutMs: IMPORT },
  "studioData.listErasedPlayers": { method: "GET", path: "/studio-data/erased-players", retry: "safe" },

  // ── Store (studio backend) ─────────────────────────────────────────────────────────────────────────────────────
  "store.studio.getCatalog": { method: "GET", path: "/store/studio/catalog", retry: "safe" },
  "store.studio.getPlayer": { method: "GET", path: "/store/studio/players/{player}", retry: "safe" },
  "store.studio.getPlayerHistory": { method: "GET", path: "/store/studio/players/{player}/history", retry: "safe" },
  "store.studio.grant": { method: "POST", path: "/store/studio/players/{player}/grants", retry: "idempotency-key" },
  "store.studio.consume": { method: "POST", path: "/store/studio/players/{player}/consume", retry: "idempotency-key" },
  "store.studio.purchase": { method: "POST", path: "/store/studio/players/{player}/purchases", retry: "idempotency-key" },
  "store.studio.updateItem": { method: "PATCH", path: "/store/studio/players/{player}/items/{instanceId}", retry: "idempotency-key" },
  "store.studio.reverse": { method: "POST", path: "/store/studio/players/{player}/reversals", retry: "idempotency-key" },
  "store.studio.syncMetaPurchases": { method: "POST", path: "/store/studio/players/{player}/platform-purchases/meta", retry: "never" },
  // "re-running a file changes nothing" (catalog); holdings: "the same row again is unchanged" (once per source).
  "store.studio.importCatalog": { method: "POST", path: "/store/studio/imports/catalog", retry: "safe", timeoutMs: IMPORT },
  "store.studio.importHoldings": { method: "POST", path: "/store/studio/imports/holdings", retry: "safe", timeoutMs: IMPORT },
  // ── Voice (studio backend): grants and live changes for a session's voice ───────────────────────────────────────
  "voice.grant": { method: "POST", path: "/organizations/{orgId}/voice/sessions/{sessionId}/grants", retry: "never" },
  "voice.revoke": { method: "DELETE", path: "/organizations/{orgId}/voice/sessions/{sessionId}/participants/{participantId}", retry: "never" },
  "voice.mute": { method: "POST", path: "/organizations/{orgId}/voice/sessions/{sessionId}/participants/{participantId}/mute", retry: "safe" },
  "voice.unmute": { method: "POST", path: "/organizations/{orgId}/voice/sessions/{sessionId}/participants/{participantId}/unmute", retry: "safe" },
  "voice.kick": { method: "POST", path: "/organizations/{orgId}/voice/sessions/{sessionId}/participants/{participantId}/kick", retry: "never" },
  "voice.updateParticipant": { method: "PATCH", path: "/organizations/{orgId}/voice/sessions/{sessionId}/participants/{participantId}", retry: "safe" },
  "voice.batch": { method: "POST", path: "/organizations/{orgId}/voice/sessions/{sessionId}/participants/batch", retry: "never" }
} as const satisfies Record<string, OperationSpec>;

export type OperationId = keyof typeof OPERATIONS;

/** The public keys that sign player tokens (no credential: never sent with your API key). */
export const PLAYER_TOKEN_KEYS_PATH = "/player-auth/keys";
