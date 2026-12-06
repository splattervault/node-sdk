// A matchmaker's backend: when a match forms, get it a dedicated server near its players and hand them its address.
//
// - Region "AUTO" + the players' addresses: the region nearest them. With one of your pools there set to auto-claim,
//   the session gets a warm server from it (seconds); otherwise a new one starts (about a minute).
// - Or claim a pool you pick yourself (SV_POOL_ID; or SV_POOL_ID=nearest with SV_GAME_TYPE_ID: your pool of that game
//   nearest the players, in a region or an area such as us-east), falling back to a new session when it has no idle
//   server.
// - Wait until the game is ready and players can be sent to it; for a browser game, until it has its wss:// URL.
// - Your own match ticket goes to the game as a launch argument (or your game server fetches it from you by the
//   session's join code); players get the URL and their ticket from you.
// - Stop the session at the match's end. idleTimeoutMinutes and scheduledEndTime stop it anyway if that never comes.
//
//   SV_API_KEY=sv_org_... [SV_POOL_ID=12 | SV_POOL_ID=nearest SV_GAME_TYPE_ID=9] [SV_BROWSER=1] \
//     npx tsx examples/match-server.ts 198.51.100.7 203.0.113.42
import { randomBytes } from "node:crypto";
import { pathToFileURL } from "node:url";

import { connectionUrl, poolClaimConflict, type ServerPool, SplatterVault } from "@splattervault/server";

export interface Match {
  id: string;
  /** The players' public addresses, as your backend sees them (at most 32). */
  playerIps: string[];
  /** Your own ticket for the match: the game server admits only players who hold it. */
  ticket: string;
}

export interface MatchServer {
  sessionId: number;
  /** wss://<ip>:<port> for a browser game (Browser players turned on), else null. */
  url: string | null;
  /** Native clients: host and port. */
  host: string;
  port: number;
}

export interface MatchServerOptions {
  gameKey: string;
  /** Claim from this pool first (one without auto-claim, or one you picked). */
  poolId?: number;
  /** A browser game: wait for the wss:// URL. */
  browser?: boolean;
  /**
   * How long to wait for the server, in ms (default 3 minutes; 6 for a browser game, whose new server may wait up to
   * about two minutes for its certificate, in rare cases about four and a half).
   */
  timeoutMs?: number;
}

/** The launch argument your game reads its match ticket from (user-configurable in the game console). */
const TICKET_ARG = "--match-ticket";
const SAFETY_IDLE_MINUTES = 10; // stop 10 minutes after the last player leaves...
const SAFETY_MAX_MATCH_MS = 2 * 3600_000; // ...and 2 hours after the start at the most

export async function serverForMatch(sv: SplatterVault, match: Match, options: MatchServerOptions): Promise<MatchServer> {
  let sessionId: number | null = null;
  if (options.poolId !== undefined) sessionId = await claimFromPool(sv, options.poolId, match);
  if (sessionId === null) {
    const session = await sv.sessions.create({
      gameTypeConfigKey: options.gameKey,
      region: "AUTO",
      playerIps: match.playerIps,
      friendlyName: `Match ${match.id}`,
      environmentVariables: { [TICKET_ARG]: match.ticket },
      idleTimeoutMinutes: SAFETY_IDLE_MINUTES,
      scheduledEndTime: new Date(Date.now() + SAFETY_MAX_MATCH_MS).toISOString(),
      autoDestroyOnProcessExit: true // the game exiting at the match's end stops the session too
    });
    sessionId = session.id;
  }
  // Polls until the game says it is ready and its connection is known, and for a browser game its wss:// URL, which
  // appears once the server has started the game with its certificate (never in the create or claim answer). Or
  // rejects: SessionWaitError session_ended / wait_timeout; then stop the session and try another.
  const ready = await sv.sessions.waitUntilReady(sessionId, {
    timeoutMs: options.timeoutMs ?? (options.browser === true ? 360_000 : 180_000),
    waitForConnection: true,
    requireSecureUrl: options.browser === true
  });
  const connection = ready.connection!;
  // Players join on connection.host and connection.primaryPort (or connection.url), not slaveIp and slavePort.
  return { sessionId, url: connectionUrl(connection), host: connection.host!, port: connection.primaryPort! };
}

/** A warm server from the pool for the match, or null when the pool has none idle. */
async function claimFromPool(sv: SplatterVault, poolId: number, match: Match): Promise<number | null> {
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const claim = await sv.serverPools.claim(poolId, {
        friendlyName: `Match ${match.id}`,
        argOverrides: { [TICKET_ARG]: match.ticket },
        idleTimeoutMinutes: SAFETY_IDLE_MINUTES,
        scheduledEndTime: new Date(Date.now() + SAFETY_MAX_MATCH_MS).toISOString(),
        autoDestroyOnProcessExit: true
      });
      return claim.sessionId;
    } catch (err) {
      // A 409 claimed nothing. "busy" (another claim was running, or the idle server could not take the session):
      // one more try shortly. "no_warm_server": fall back to a new session. null: a real failure (403: the key
      // lacks org:manage_pools; 404: no such pool; 400: the pool is paused, or credits).
      const conflict = poolClaimConflict(err);
      if (conflict === null) throw err;
      if (conflict === "busy" && attempt === 1) {
        await new Promise((r) => setTimeout(r, 1000));
        continue;
      }
      return null;
    }
  }
  return null;
}

/** How many of the best-ranked regions a pool may be in to count as "near" the players. */
const NEAR_REGIONS = 3;

/**
 * Your active pool of this game nearest the players (in one of the 3 regions ranked best for them), or null: then
 * create the session with region "AUTO" instead. Pools with auto-claim on are used by that create anyway.
 *
 * A pool's region is a region code ("NYC3") or an area id ("us-east", whose servers run in that area's regions): for
 * each ranked region, a pool in that region is taken first, then a pool whose area holds it. An area pool's server
 * may run in another region of the area: the claimed session's region says which.
 */
export async function nearestPool(sv: SplatterVault, gameTypeConfigId: number, playerIps: string[]): Promise<ServerPool | null> {
  const [{ regions }, pools] = await Promise.all([sv.regions.nearest(playerIps), sv.serverPools.list()]);
  const usable = pools.filter((p) => p.gameTypeConfigId === gameTypeConfigId && p.status === "active" && p.provisioningMode !== "dry_run");
  for (const region of regions.slice(0, NEAR_REGIONS)) {
    const pool =
      usable.find((p) => p.region.toUpperCase() === region.slug.toUpperCase()) ??
      (region.area ? usable.find((p) => p.region.toLowerCase() === region.area) : undefined);
    if (pool) return pool;
  }
  return null;
}

/** At the match's end. Answers the credits it cost. */
export async function endMatch(sv: SplatterVault, sessionId: number): Promise<number> {
  const { totalCost } = await sv.sessions.stop(sessionId);
  return totalCost;
}

// Run directly (not when imported): a match for the player addresses given on the command line.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const sv = new SplatterVault({ apiKey: process.env.SV_API_KEY, userAgent: "example-matchmaker/1.0" });
  const match: Match = { id: "m-1001", playerIps: process.argv.slice(2), ticket: randomBytes(16).toString("base64url") };
  let poolId: number | undefined;
  if (process.env.SV_POOL_ID === "nearest") poolId = (await nearestPool(sv, Number(process.env.SV_GAME_TYPE_ID), match.playerIps))?.id;
  else if (process.env.SV_POOL_ID) poolId = Number(process.env.SV_POOL_ID);
  const server = await serverForMatch(sv, match, { gameKey: process.env.SV_GAME_KEY ?? "my-game", poolId, browser: process.env.SV_BROWSER === "1" });
  console.log(`match ${match.id} → session ${server.sessionId}: ${server.url ?? `${server.host}:${server.port}`} (ticket ${match.ticket})`);
  // ... the match is played ...
  console.log(`stopped; it cost ${await endMatch(sv, server.sessionId)} credits`);
}
