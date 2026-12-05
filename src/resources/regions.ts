import { type HttpClient, type RequestOptions } from "../core/http.js";
import type { NearestRegionsAnswer } from "../types.js";

/** The most player addresses `regions.nearest()` (and a session create's `playerIps`) takes. */
export const MAX_PLAYER_IPS = 32;

/** The regions SplatterVault runs game servers in. */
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
   * const best = regions[0]?.slug; // e.g. "NYC3"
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
}
