import { type HttpClient, type RequestOptions } from "../core/http.js";
import type { NearestRegionsAnswer, PlayerArea, PlayerAreasAnswer, ReadyTimesAnswer, RegionAreasAnswer, RegionAreasQuery } from "../types.js";

/** The most player addresses `regions.nearest()` (and a session create's `playerIps`) takes. */
export const MAX_PLAYER_IPS = 32;

/** The most player addresses `regions.playerAreas()` takes. */
export const MAX_PLAYER_AREA_IPS = 100;
/** The most areas `regions.playerAreas()` takes in `options.areas`: every area the API has (8, `latam` included). */
const MAX_PLAYER_AREA_LIST = 8;

/** Which game `regions.readyTimes()` answers for (`gameKey` or `gameTypeConfigId`), and how. */
export interface ReadyTimesGame {
  gameTypeConfigId?: number;
  gameKey?: string;
  /** The scope the session would be created in. */
  organizationId?: number;
  /** The server size; default the game's. */
  serverSizeId?: number;
  /** `false`: skip the "server waiting now" check, for a session that starts later. */
  live?: boolean;
}

/** The regions SplatterVault runs game servers in, and the areas (such as `us-east`) that group them. */
export class Regions {
  /** @internal */
  constructor(private readonly http: HttpClient) {}

  /**
   * Ranks the regions for a group of players, best first, by the rule of a session create's region `AUTO`: the
   * smallest mean distance to the players (by GeoIP), ties broken by the distance to the farthest one. Send the
   * players' public addresses as your backend sees them (IPv4 or IPv6, at most 32; used to rank, never stored);
   * none (or an empty list): ranked from your server's own address. `basis` says which (`"players"`, `"requester"`,
   * `"none"`) and `playersLocated` how many were placed.
   *
   * Use it to pick the pool to claim from (`serverPools.list()`, by `region`). To start a session, region `AUTO` with
   * `playerIps` does the same ranking for you (and also skips regions that do not sell your server size, so treat the
   * first region here as a preference).
   *
   * A public route: the SDK sends it WITHOUT your API key. Rate limited to 120 requests a minute per calling address
   * (429 then; the SDK retries it like any read).
   *
   * ```ts
   * const { regions } = await sv.regions.nearest(["198.51.100.23", "203.0.113.54"]);
   * const best = regions[0]?.slug; // e.g. "NYC3"; regions[0]?.area is its area, e.g. "us-east" (null: none)
   * ```
   * @see POST /regions/nearest (`regions.nearest`)
   */
  nearest(playerIps?: readonly string[], options?: RequestOptions): Promise<NearestRegionsAnswer> {
    if (playerIps !== undefined) {
      if (!Array.isArray(playerIps) || !playerIps.every((ip) => typeof ip === "string")) {
        throw new TypeError("playerIps must be an array of IP address strings");
      }
      if (playerIps.length > MAX_PLAYER_IPS) throw new RangeError(`playerIps holds at most ${MAX_PLAYER_IPS} addresses (got ${playerIps.length})`);
    }
    return this.http.call("regions.nearest", { body: playerIps === undefined ? {} : { playerIps: [...playerIps] }, options });
  }

  /**
   * Places players in the areas (`us-east`, `europe`, ...) by GeoIP, to queue them by area before you start a match.
   * Send each player's own public address, never a proxy's (IPv4 or IPv6, 1 to 100; used to place, never
   * stored). `options.areas`: the areas (1 to 8 ids, see `areas()`) to choose among; leave it out to choose among all
   * of them (`latam` only while SplatterVault has one of its cities switched on). Each placed player gets the nearest of
   * them. Their order only breaks exact ties and sets the default for players who can't be placed. The answer has one
   * row per address, in the order you sent them: `ip`, `located`, `area`, `region`, `countryCode` and `vpn`. `region` is
   * the area's nearest DigitalOcean region; only in `latam`, which has none, is it a Vultr city (`VSAO`, `VMEX` or
   * `VSCL`). An address that cannot be placed comes back with `located: false`, the first area you listed (`us-east`
   * when you list none), and a null `region` and `countryCode`. `vpn` is true when the address belongs to a network on
   * SplatterVault's list of VPN providers, hosting and cloud networks and some Tor networks. It is a hint, not proof:
   * some home and business connections on those networks answer true; false only means the network is not on the list
   * or the address cannot be checked (a private address, for one); and the list may change. Do not block or kick a
   * player on it alone. It is reported on its own, whatever `located` says. A player on a VPN is placed by the VPN's
   * exit, so their area may not be where they are. Send each player's own address, never a proxy's, relay's or load
   * balancer's: those answer true, in the proxy's area.
   *
   * Needs your API key (the SDK sends it). Rate limited to 500 requests a minute per caller (your key's organization,
   * or your account), from any address. One call per player caps a matchmaker at about 8 lookups a second, so batch up
   * to 100 addresses in one call. A 429 has no code (`status` 429) and `retryAfter` from `X-RateLimit-Reset`: wait for
   * the window to end, or batch; don't count on the SDK's own retries (it waits out at most 10 seconds by itself).
   *
   * ```ts
   * const { players } = await sv.regions.playerAreas(tickets.map((t) => t.ip), { areas: ["us-east", "europe"] });
   * const queue = players.filter((p) => p.area === "us-east"); // start these with region: "us-east"
   * ```
   * @see POST /regions/player-areas (`regions.playerAreas`)
   */
  playerAreas(playerIps: readonly string[], options?: { areas?: readonly string[] }, requestOptions?: RequestOptions): Promise<PlayerAreasAnswer> {
    if (!Array.isArray(playerIps) || !playerIps.every((ip) => typeof ip === "string")) {
      throw new TypeError("playerIps must be an array of IP address strings");
    }
    if (playerIps.length < 1 || playerIps.length > MAX_PLAYER_AREA_IPS) {
      throw new RangeError(`playerIps holds 1 to ${MAX_PLAYER_AREA_IPS} addresses (got ${playerIps.length})`);
    }
    if (options !== undefined && (options === null || typeof options !== "object")) throw new TypeError("options must be an object");
    const areas = options?.areas;
    if (areas !== undefined) {
      if (!Array.isArray(areas) || !areas.every((a) => typeof a === "string")) throw new TypeError("areas must be an array of area id strings");
      if (areas.length < 1 || areas.length > MAX_PLAYER_AREA_LIST) throw new RangeError(`areas holds 1 to ${MAX_PLAYER_AREA_LIST} area ids (got ${areas.length})`);
    }
    return this.http.call("regions.playerAreas", {
      body: { playerIps: [...playerIps], ...(areas === undefined ? {} : { areas: [...areas] }) },
      options: requestOptions
    });
  }

  /**
   * `playerAreas()` for one address: that player's row (`ip`, `located`, `area`, `region`, `countryCode`, `vpn`). The same
   * limit of 500 requests a minute per caller applies: one call per player caps a matchmaker at about 8 lookups a
   * second, so batch up to 100 addresses with `playerAreas()`.
   *
   * ```ts
   * const { area } = await sv.regions.playerArea("203.0.113.10", { areas: ["us-east", "europe"] });
   * ```
   * @see POST /regions/player-areas (`regions.playerAreas`)
   */
  playerArea(playerIp: string, options?: { areas?: readonly string[] }, requestOptions?: RequestOptions): Promise<PlayerArea> {
    if (typeof playerIp !== "string") throw new TypeError("playerIp must be an IP address string");
    return this.playerAreas([playerIp], options, requestOptions).then((answer) => answer.players[0] as PlayerArea);
  }

  /**
   * Typical time from starting a session to the game being ready, per region, for one game: show it next to each
   * region in a picker. Name the game by `gameTypeConfigId` or `gameKey`. Each region has `medianSeconds`,
   * `warmMedianSeconds` and `coldMedianSeconds` over the last `windowDays` days of the game's sessions (`null` while
   * `enoughData` is false, under `minSessions` sessions), and `serverWaitingNow`: a server your next session there
   * would start on is already running and free (`live: false` skips that check, for a session that starts later).
   * A region that is not DigitalOcean's, such as the Latin America cities (`latam` area), and has too little data
   * carries `estimatedSeconds` with `estimated: true` instead: a typical figure, not a measurement. Say "about" when
   * you show it. `organizationId` is the scope the session would be created in (an organization key reads its own);
   * `serverSizeId` the size (default the game's).
   *
   * Needs your API key (the SDK sends it). The game must be one your key may start sessions on (else 404). Never
   * cached; rate limited to 60 requests a minute per caller.
   *
   * ```ts
   * const { regions } = await sv.regions.readyTimes({ gameKey: "my-game" });
   * const secs = (r) => r.medianSeconds ?? r.estimatedSeconds; // undefined: nothing to show
   * ```
   * @see GET /regions/ready-times (`regions.readyTimes`)
   */
  readyTimes(game: ReadyTimesGame, requestOptions?: RequestOptions): Promise<ReadyTimesAnswer> {
    if (game === null || typeof game !== "object") throw new TypeError("game must be an object naming the game: { gameKey } or { gameTypeConfigId }");
    const { gameTypeConfigId, gameKey, organizationId, serverSizeId, live } = game;
    if (gameKey === undefined && gameTypeConfigId === undefined) throw new TypeError("name the game: gameKey or gameTypeConfigId");
    if (gameKey !== undefined && (typeof gameKey !== "string" || gameKey.trim() === "")) throw new TypeError("gameKey must be your game's key (a non-empty string)");
    for (const [name, value] of [["gameTypeConfigId", gameTypeConfigId], ["organizationId", organizationId], ["serverSizeId", serverSizeId]] as const) {
      if (value !== undefined && (!Number.isSafeInteger(value) || value < 1)) throw new TypeError(`${name} must be a positive integer`);
    }
    if (live !== undefined && typeof live !== "boolean") throw new TypeError("live must be a boolean");
    return this.http.call("regions.readyTimes", {
      query: { gameTypeConfigId, gameKey, organizationId, serverSizeId, live },
      options: requestOptions
    });
  }

  /**
   * The areas (`us-east`, `europe`, ...) a session create's `region` may name, each with its `id`, `label` and region
   * codes, in display order. Send an area's `id` as `region` to start in the best available region of that area for
   * `playerIps` (else your server's address). The session never leaves the area, a warm pool server included: when no
   * region of it can take the session, the create is 400. The session's `region` says where it runs, and its
   * `requestedArea` the area you asked for. New areas may be added: treat `id` as any string.
   *
   * `gameKey`: your game's key (or id), for the regions that game may use (such as the Vultr cities switched on for
   * it). Games are private by default, so with a `gameKey` the SDK sends your API key; without one it sends no key.
   * `for: "pools"`: the areas a server pool's `region` may name instead (no game, never with the key).
   *
   * A public route, rate limited to 120 requests a minute per calling address (429 then; the SDK retries it like any
   * read). The answer may be kept 5 minutes.
   *
   * ```ts
   * const { areas } = await sv.regions.areas({ gameKey: "my-game" });
   * // [{ id: "us-east", label: "US East", regions: ["NYC3", "NYC1", "TOR1", ...] }, ...]
   * await sv.sessions.create({ gameTypeConfigKey: "my-game", region: "us-east", playerIps });
   * ```
   * @see GET /regions/areas (`regions.areas`)
   */
  areas(options?: RegionAreasQuery, requestOptions?: RequestOptions): Promise<RegionAreasAnswer> {
    if (options !== undefined && (options === null || typeof options !== "object")) throw new TypeError("options must be an object");
    const gameKey = options?.gameKey;
    const use = options?.for;
    if (gameKey !== undefined && (typeof gameKey !== "string" || gameKey.trim() === "")) {
      throw new TypeError("gameKey must be your game's key (a non-empty string)");
    }
    if (use !== undefined && use !== "sessions" && use !== "pools") throw new TypeError('for must be "sessions" or "pools"');
    return this.http.call("regions.areas", {
      query: { gameKey, for: use },
      // The key only changes a game's list (a private game's own regions): it goes nowhere else.
      withKey: gameKey !== undefined && use !== "pools",
      options: requestOptions
    });
  }
}
