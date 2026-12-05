import type { SessionConnection } from "./types.js";

/**
 * The `wss://` URL browsers connect to (`connection.url`, e.g. `wss://203.0.113.10:8100`), or null when the session has
 * none (yet).
 *
 * SplatterVault sets `url` only for a game with **Browser players (secure WebSockets)** turned on, once the server
 * has started the room's game with its certificate for its IP address (never in the create or claim answer), and
 * only while that certificate is valid (`connection.tlsExpiresAt`). It is an IP-address URL on purpose: the certificate is for the
 * IP. This helper never builds a URL itself (from `host` and `primaryPort`, say): a URL SplatterVault did not give
 * would fail the browser's certificate check. To wait for it, use
 * `sv.sessions.waitUntilReady(id, { requireSecureUrl: true })`.
 *
 * ```ts
 * const ready = await sv.sessions.waitUntilReady(sessionId, { requireSecureUrl: true });
 * const url = connectionUrl(ready.connection); // hand it to the match's players
 * ```
 */
export function connectionUrl(connection: SessionConnection | null | undefined): string | null {
  const url = (connection as { url?: unknown } | null | undefined)?.url;
  return typeof url === "string" && url !== "" ? url : null;
}
