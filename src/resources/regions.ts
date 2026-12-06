import { type HttpClient, type RequestOptions } from "../core/http.js";
import type { NearestRegionsAnswer, RegionAreasAnswer, RegionAreasQuery } from "../types.js";

/** The most player addresses `regions.nearest()` (and a session create's `playerIps`) takes. */
export const MAX_PLAYER_IPS = 32;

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
