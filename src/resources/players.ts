import { type HttpClient, type RequestOptions } from "../core/http.js";
import type {
  PlayerConnectExchangeRequest,
  PlayerConnection,
  PlayerConnectionStatus,
  PlayerConnectStarted,
  PlayerConnectStartRequest,
  PlayerImportReport,
  PlayerImportRequest,
  PlayerServerStartRequest,
  PlayerServerStarted,
  PlayerServerStopped,
  PlayerServerSummary,
  PlayerSignIn,
  StudioSignInRequest
} from "../types.js";

function checkPlayerId(playerId: unknown): void {
  if (typeof playerId !== "string" || playerId === "") throw new TypeError("playerId must be the player's SplatterVault player id (a non-empty string)");
}

function checkGameId(gameId: unknown): void {
  if (typeof gameId !== "number" || !Number.isSafeInteger(gameId) || gameId < 1) throw new TypeError("gameId must be your game's id (a positive integer)");
}

/** Connecting a player's SplatterVault account to your game (`sv.players.connect`). */
export class PlayerConnect {
  /** @internal */
  constructor(private readonly http: HttpClient) {}

  /**
   * Makes a link for one of your players to connect their SplatterVault account and approve a monthly limit. Send the
   * player's browser to `authorizeUrl` (it works once, for `expiresIn` seconds). They come back to `redirectUri` (one
   * registered for the game) with `code` and `state`: check that `state` is the one tied to this player's browser
   * session, then call {@link PlayerConnect.exchange} within 60 seconds. Not retried by the SDK.
   * @see POST /studio/player-connect (`playerServers.connect.start`)
   */
  start(body: PlayerConnectStartRequest, options?: RequestOptions): Promise<PlayerConnectStarted> {
    checkGameId(body?.gameId);
    checkPlayerId(body?.playerId);
    return this.http.call("playerServers.connect.start", { body, options });
  }

  /**
   * Trades the `code` the player came back with for the connection: the player is connected. The code works once,
   * within 60 seconds; `redirectUri` must be the one you started with. Not retried by the SDK.
   * @see POST /studio/player-connect/exchange (`playerServers.connect.exchange`)
   */
  exchange(body: PlayerConnectExchangeRequest, options?: RequestOptions): Promise<PlayerConnection> {
    return this.http.call("playerServers.connect.exchange", { body, options });
  }
}

/** A connected player's servers, paid from their own SplatterVault account (`sv.players.servers`). */
export class PlayerServers {
  /** @internal */
  constructor(private readonly http: HttpClient) {}

  /**
   * Starts a server for a connected player. `gameId` and `serverSizeId` are required; `launchArgs` may only hold the
   * arguments the game lets players set (any other flag is 400 `bad_launch_args`). Refusals to handle: 402
   * `insufficient_credits` (send the player to `err.buyUrl`), `not_connected`, `spending_off`, `spending_limit_reached`, `too_many_servers`. Not
   * retried by the SDK.
   * @see POST /studio/players/{playerId}/servers (`playerServers.start`)
   */
  start(playerId: string, body: PlayerServerStartRequest, options?: RequestOptions): Promise<PlayerServerStarted> {
    checkPlayerId(playerId);
    checkGameId(body?.gameId);
    return this.http.call("playerServers.start", { path: { playerId }, body, options });
  }

  /**
   * The player's servers you started for `gameId`: every running one and the newest 20.
   * @see GET /studio/players/{playerId}/servers (`playerServers.list`)
   */
  list(playerId: string, query: { gameId: number }, options?: RequestOptions): Promise<PlayerServerSummary[]> {
    checkPlayerId(playerId);
    checkGameId(query?.gameId);
    return this.http.call("playerServers.list", { path: { playerId }, query: { gameId: String(query.gameId) }, options });
  }

  /**
   * Stops a server you started for the player (a server still starting is cancelled). Not retried by the SDK.
   * @see POST /studio/players/{playerId}/servers/{sessionId}/stop (`playerServers.stop`)
   */
  stop(playerId: string, sessionId: number, options?: RequestOptions): Promise<PlayerServerStopped> {
    checkPlayerId(playerId);
    if (!Number.isSafeInteger(sessionId) || sessionId < 1) throw new TypeError("sessionId must be the server's id (a positive integer)");
    return this.http.call("playerServers.stop", { path: { playerId, sessionId }, options });
  }
}

/** Studio player sign-in from your backend: sign players in with your own ids, import players, erase players. */
export class Players {
  /** Connect a player's SplatterVault account: `start`, then `exchange` on their return. */
  readonly connect: PlayerConnect;
  /** Servers for a connected player, paid from their SplatterVault account: `start`, `list`, `stop`. */
  readonly servers: PlayerServers;

  /** @internal */
  constructor(private readonly http: HttpClient) {
    this.connect = new PlayerConnect(http);
    this.servers = new PlayerServers(http);
  }

  /**
   * Signs a player in with your own id for them (`externalId`, 1-128 visible ASCII characters) and answers a player
   * token (about an hour) to hand to that player's game client. The same `externalId` is always the same player.
   * The key needs org:issue_player_tokens; the game's "studio" sign-in must be on. Not retried by the SDK.
   * @see POST /player-auth/studio (`playerAuth.studio.signIn`)
   */
  signIn(body: StudioSignInRequest, options?: RequestOptions): Promise<PlayerSignIn> {
    return this.http.call("playerAuth.studio.signIn", { body, options });
  }

  /**
   * Imports players from other systems (at most 1,000 rows, 1 MB): their identities, emails, bcrypt password hashes
   * and names. `dryRun: true` writes nothing; the same rows again change nothing, so the SDK retries this call. The
   * key needs org:import_players.
   * @see POST /player-auth/studio/import (`playerAuth.studio.importPlayers`)
   */
  import(body: PlayerImportRequest, options?: RequestOptions): Promise<PlayerImportReport> {
    return this.http.call("playerAuth.studio.importPlayers", { body, options });
  }

  /**
   * Erases a player and everything every studio service keeps about them (identities, data in every game, store
   * holdings). It cannot be undone; their tokens stop working. Resolves when erased (204). Not retried by the SDK.
   * The key needs org:issue_player_tokens.
   * @see DELETE /player-auth/studio/players/{playerId} (`playerAuth.studio.erasePlayer`)
   */
  erase(playerId: string, options?: RequestOptions): Promise<void> {
    return this.http.call("playerAuth.studio.erasePlayer", { path: { playerId }, options });
  }

  /**
   * Whether a player is connected, their spending this month and whether a server can start now (`canStart`).
   * `buyUrl` is always a page where the player buys credits, and `needsCredits` is true when their credits are low:
   * show them the link before they try to start. A player who is not connected is `connected: false`, not an error.
   * @see GET /studio/players/{playerId}/connection (`playerServers.connection`)
   */
  connection(playerId: string, query: { gameId: number }, options?: RequestOptions): Promise<PlayerConnectionStatus> {
    checkPlayerId(playerId);
    checkGameId(query?.gameId);
    return this.http.call("playerServers.connection", { path: { playerId }, query: { gameId: String(query.gameId) }, options });
  }
}
