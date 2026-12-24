# @splattervault/server

The SplatterVault SDK for your **game backend and always-on servers** (Node.js 20+, TypeScript types included, no
runtime dependencies).

- **Game servers**: start a dedicated server for a match near its players, or claim a warm one from a pool in
  seconds; stop, rename, reschedule; credits and subscriptions.
- **Browser games**: a `wss://` address with a trusted certificate for every server, and the TLS helpers your game
  server needs (`@splattervault/server/game-server`).
- **Players**: sign players in with your own ids, import players from other systems, erase a player and everything
  kept about them.
- **Player data**: read and write each player's data and your game's data, with versions for safe concurrent changes.
- **Store**: grant, consume, buy with virtual currency and reverse, each applied exactly once; catalog and holdings
  imports.
- **Player tokens**: verify, offline, that a player connecting to your game server really signed in to SplatterVault.

> **Preview (0.x).** The API surface may still change between minor versions; see the [CHANGELOG](CHANGELOG.md).

## Your API key stays on your servers

This SDK calls the Studio API with an **organization API key** (`sv_org_...`). Anyone who holds that key can act as
your studio: grant items, read and erase players, start servers billed to you. So:

- Put the key only on your backend and always-on servers (an environment variable or your secret manager). **Never on a
  match room, in a game build, a web page or a mobile app**, never in a repository.
- The SDK refuses to start in a browser, a web worker, React Native, Electron or NW.js (anything you ship to players),
  and it never logs or prints the key (not even in `console.log(sv)` or in errors).
- The key only travels over https to the URL you configured: the SDK refuses a plain-http `baseUrl` except for
  localhost / 127.0.0.1 / [::1] (a local mock), and it **never follows a redirect** (a 3xx is an error with code
  `redirect_not_followed`), so the key is never sent to another address.
- Give each key only the permissions it needs (console → your organization → API keys), and rotate it if it leaks.

Game clients do not use this SDK. They sign their player in (Steam, Meta, email, a guest, your own backend…) and call
the player routes with a short-lived **player token**, using the SDK of their engine:
[Unity](https://github.com/splattervault/unity-sdk), [Unreal](https://github.com/splattervault/unreal-sdk) or
[Godot](https://github.com/splattervault/godot-sdk).

## Install

```sh
npm install @splattervault/server
```

Works from ESM (`import`) and CommonJS (`require`), on Node.js 20, 22, 24 and later. Both load the same single copy of
the SDK (the ES module entry re-exports the CommonJS build), so `instanceof SplatterVaultError` holds whichever way an
error was created.

## Quick start

```ts
import { SplatterVault } from "@splattervault/server";

const sv = new SplatterVault({ apiKey: process.env.SV_API_KEY });
// With no apiKey option, the SDK reads SV_API_KEY itself.
```

One client per process is enough; it is safe to share.

### Give a match a dedicated server

When your matchmaker forms a match, start a session **near its players**: region `AUTO` with the players' addresses
picks the region nearest them, and when one of your pools in that region (or in its area) has **auto-claim** on, the
session gets a warm server from it (already running: seconds) instead of a new one (about a minute):

```ts
import { connectionUrl, SplatterVault } from "@splattervault/server";

const sv = new SplatterVault();

async function serverForMatch(match: { id: string; playerIps: string[]; ticket: string }) {
  const session = await sv.sessions.create({
    gameTypeConfigKey: "my-game",
    region: "AUTO", // the region nearest the players...
    playerIps: match.playerIps, // ...as your backend sees them (IPv4/IPv6, at most 32; used to rank, never stored)
    friendlyName: `Match ${match.id}`,
    // Your own match ticket, as a launch argument your game declares and reads. Declare it Hidden in the console:
    // your backend can still set it on every create, and a hidden value is never shown or returned in session
    // listings (a user-configurable one is). The flag must match the declared one exactly: unknown flags are ignored.
    environmentVariables: { "--match-ticket": match.ticket },
    // Safety stops, in case your backend never says the match is over:
    idleTimeoutMinutes: 10, // 10 minutes after the last player leaves
    scheduledEndTime: new Date(Date.now() + 2 * 3600_000).toISOString() // and 2 hours at the most
  });
  // Pending until the server is up. Wait until the game says it is ready AND players can be sent to it.
  const ready = await sv.sessions.waitUntilReady(session.id, { waitForConnection: true });
  return {
    sessionId: ready.id,
    // A browser game: wait with { requireSecureUrl: true } instead, so url is there (see "Browser games").
    url: connectionUrl(ready.connection), // wss://<ip>:<port> for a browser game, else null
    host: ready.connection!.host!, // native clients: host and primaryPort
    port: ready.connection!.primaryPort!
  };
}

// When the match is over:
const { totalCost } = await sv.sessions.stop(sessionId); // credits billed for this session
```

If the match falls apart while its server is still starting (status `Pending`) or before a scheduled one starts
(`Scheduled`), delete it instead: `stop` refuses a session that is not Active (400 "Can only stop active sessions").

```ts
// A session that has not started yet (Pending or Scheduled), credit or subscription: it ends Not Active and
// SplatterVault releases its server (nothing ran for a Scheduled session).
const { session: deleted } = await sv.sessions.deletePending(sessionId);
```

For a Scheduled session, `sv.sessions.cancelSchedule(sessionId)` (or `sv.sessions.subscription.cancelSchedule`) is the
alternative. `deletePending` refuses with 400 ("Can only delete pending or scheduled sessions") once the session is no
longer Pending or Scheduled: read it with `sv.sessions.get(sessionId)`. Active: stop it instead. Not Active: it already
ended (for example an earlier delete whose answer was lost). An organization key needs Stop own sessions
(`org:stop_own_sessions`, its own sessions) or Stop sessions (`org:stop_sessions`). Like `stop`, it is never sent again
by the SDK.

Hand the players the address and **your own** ticket (your backend made it; SplatterVault never sees players'
tickets unless you pass one as above). Instead of a launch argument, your game server may also fetch the match from
your backend itself, keyed by the session's join code (`CODE`, see "On a SplatterVault game server").

`waitUntilReady` polls the session with a growing interval (2 s, then up to 10 s) until it is Active and its game
says it is ready (`ready: true`; a game with no ready signal is returned once its `readyDeadlineAt` passes, with
`ready: false`; `{ waitForGameReady: false }` returns as soon as it is Active). `{ waitForConnection: true }` also
waits until the session's `connection` has its `host` and `primaryPort` (a game launched with the room port,
`{{slavePort}}`, learns it once the server has started the room), and `{ requireSecureUrl: true }` until it has its
`url` (browser games). It rejects with a `SessionWaitError`: `session_ended` (with `sessionStatus` and `stopReason`,
e.g. `GAME_CRASH`) or `wait_timeout` (`timeoutMs`, default 5 minutes; the message says what was still missing, and a status check that
fails at the deadline counts as not ready in time, with that failure as `cause`), and honours `signal`.

Send players to `connection.host` and `connection.primaryPort`, not `slaveIp` and `slavePort`: `slavePort` is the room
port the server gave the session, which only games launched with `{{slavePort}}` or `{{port}}` listen on.

Browser games use `connection.url` only (`wss://<server IP>:<port>`), for players and for your own backend's calls to
the game server: the certificate is issued for the server's IP address, and `connection.host` can be a DNS name it
does not cover.

#### Keep a match in an area

`region` also takes an **area** id: `us-east`, `us-central`, `us-west`, `europe`, `southeast-asia`, `south-asia`, `oceania` or
`latam` (Latin America: the Vultr cities São Paulo, Mexico City and Santiago, switched on per game, for sessions only,
never for pools). The session starts in the best available region of that area for `playerIps` (else your server's address)
and never leaves it, a warm pool server included: when no region of the area can take it, the create is 400. The
session's `region` is where it runs, and `requestedArea` the area you named (null for a region code or `AUTO`).

```ts
const { areas } = await sv.regions.areas({ gameKey: "my-game" });
// [{ id: "us-east", label: "US East", regions: ["NYC3", "NYC1", "TOR1", ...] }, ...]
const session = await sv.sessions.create({ gameTypeConfigKey: "my-game", region: "us-east", playerIps });
```

`sv.regions.areas()` lists the areas with their regions, in display order. With your `gameKey` it lists the regions
your game may use (such as the Vultr cities switched on for it); games are private by default, so with a `gameKey`
the SDK sends your API key, and without one it sends none (a public route, 120 requests a minute per address).
`{ for: "pools" }` lists the areas a pool's region may name. New areas may be added: treat an id as any string.

#### Queue players by area

`sv.regions.playerAreas(playerIps, { areas })` places players in areas by GeoIP, so you can queue them by area before
you start a match. Send 1 to 100 public addresses and, optionally, 1 to 8 area ids to choose among (left out: every
area, `latam` only while SplatterVault has one of its cities switched on); each placed player gets the nearest of them.
Their order only breaks exact ties and sets the default for players who can't be placed.
The answer has one row per address, in the order you sent them: `ip`, `located`, `area`, `region`, `countryCode` and
`vpn`. `region` is the area's nearest DigitalOcean region; only in `latam`, which has none, is it a Vultr city.
An address that cannot be placed gets `located: false`, the first area you listed (`us-east` when you list none), and
a null `region` and `countryCode`. `sv.regions.playerArea(ip, { areas })` does it for one address.

`vpn` is true when the address belongs to a network on SplatterVault's list of VPN providers, hosting and cloud
networks and some Tor networks. It is a hint, not proof: some home and business connections on those networks answer
true; false only means the network is not on the list or the address cannot be checked (a private address, for one);
and the list may change. Do not block or kick a player on it alone. It is reported on its own, whatever `located` says.
A player on a VPN is placed by the VPN's exit, so their area may not be where they are: you might ask them to pick an
area, or queue them by their match's other players. Send each player's own address, never a proxy's, relay's or load
balancer's: those answer true, in the proxy's area. The type declares
`vpn: boolean`, but an API from before the field was added leaves it out, so at runtime it is then `undefined`; treat
anything but `true` as not on a VPN.

```ts
const { players } = await sv.regions.playerAreas(tickets.map((t) => t.ip), { areas: ["us-east", "europe"] });
const east = players.filter((p) => p.area === "us-east");
await sv.sessions.create({ gameTypeConfigKey: "my-game", region: "us-east", playerIps: east.map((p) => p.ip) });
```

Unlike `regions.nearest()`, it needs your API key (the SDK sends it). Limited to 500 requests a minute per caller (your
key's organization, or your account), from any address. One call per player caps a matchmaker at about 8 lookups a
second, so batch up to 100 addresses in one `playerAreas` call. On a 429, wait for the window to end (`retryAfter`,
from `X-RateLimit-Reset`) or batch; don't count on the SDK's own retries (it waits out at most 10 seconds by itself).
Addresses are used to place, never stored.

#### Show how long a region takes to be ready

`sv.regions.readyTimes({ gameKey })` (or `{ gameTypeConfigId }`) gives the typical time from starting a session to the
game being ready, per region, for one game, to show next to each region in a picker. Each region has `medianSeconds`,
`warmMedianSeconds` and `coldMedianSeconds` over the last `windowDays` days (all `null` while `enoughData` is false,
under `minSessions` sessions), its `area`, and `serverWaitingNow`: a server your next session there would start on is
already running and free (pass `live: false` to skip that check for a session that starts later). A region that is not
DigitalOcean's, such as the `latam` cities, and has too little data carries `estimatedSeconds` with `estimated: true`
instead: a typical figure, not a measurement, so show it as "about". `organizationId` and `serverSizeId` pick the scope
and size the session would use.

```ts
const { regions } = await sv.regions.readyTimes({ gameKey: "my-game" });
for (const r of regions) {
  const secs = r.medianSeconds ?? r.estimatedSeconds; // undefined: nothing to show
  if (secs !== undefined) console.log(r.region, `${r.estimated ? "about " : ""}${Math.round(secs)} s`);
}
```

Needs your API key (the SDK sends it) and a game your key may start sessions on (else 404). Never cached; limited to 60
requests a minute per caller.

#### Claim a server from a pool yourself

Pools without auto-claim (or a pool you pick yourself) are claimed directly. A claim takes the same per-match
settings as a session (`argOverrides` here is `environmentVariables` there):

```ts
import { connectionUrl, poolClaimConflict, SplatterVault } from "@splattervault/server";

async function claimForMatch(sv: SplatterVault, poolId: number, match: { id: string; ticket: string }) {
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const claim = await sv.serverPools.claim(poolId, {
        friendlyName: `Match ${match.id}`,
        argOverrides: { "--match-ticket": match.ticket },
        idleTimeoutMinutes: 10
      });
      // claim.connection is null until the server is reachable, and a room-port game's primaryPort (and a browser
      // game's url) is null in it (the server starts the room after the claim): wait for the session. A browser
      // game: { requireSecureUrl: true }.
      const ready = await sv.sessions.waitUntilReady(claim.sessionId, { waitForConnection: true });
      return { sessionId: ready.id, connection: ready.connection!, url: connectionUrl(ready.connection) };
    } catch (err) {
      const conflict = poolClaimConflict(err); // a 409 claimed nothing; null for any other error
      if (conflict === "busy" && attempt === 1) {
        await new Promise((r) => setTimeout(r, 1000)); // contention: one more try shortly
        continue;
      }
      if (conflict === null) throw err;
      return null; // "no_warm_server" (or still busy): start a session instead (above)
    }
  }
  return null;
}
```

To pick the pool nearest the players: `sv.regions.nearest(playerIps)` ranks the regions the way region `AUTO` does
(a public route: the SDK sends it without your API key; 120 requests a minute per address), each with its `area`, and
`sv.serverPools.list()` lists your organization's pools with their `region`, `status` and `autoClaim` (needs
org:view_pools). A pool's `region` is a region code or an area id (its servers then run in that area's regions): for
each ranked region, take a pool in that region, else a pool whose region is that region's `area`. The claimed
session's `region` says where its server runs. `nearestPool()` in [examples/match-server.ts](examples/match-server.ts)
puts the two together.

Creating a session, stopping one and claiming a pool server are **never retried by the SDK** (a repeat could start or
claim a second server). After a network error, look for the session with `sv.sessions.list()` before trying again.

A claim's `409` claims nothing, and the API tells its kinds apart only by the message: `poolClaimConflict(err)`
answers `"no_warm_server"` ("No warm server available in this pool": start a session instead) or `"busy"` (the
messages ending in "— retry": another claim was running, or the idle server could not take the session; trying the
claim again shortly is safe), and null for any other error. A claim's `ttlSeconds` is how long the server stays
reserved for the claim before it is bound; it never ends the match (use `idleTimeoutMinutes` or `scheduledEndTime`).
### Verify a player's token on your game server

The game client sends its player token when it connects; your server checks it **offline** against SplatterVault's
public keys (Ed25519; fetched once, then cached as long as the API's `Cache-Control` allows, and fetched again when a
token names a new key):

```ts
import { createPlayerTokenVerifier, PlayerTokenError } from "@splattervault/server";

const verifier = createPlayerTokenVerifier({ gameId: 42 }); // one for the life of the server

async function onConnect(token: string) {
  try {
    const claims = await verifier.verify(token);
    return claims.sub; // the player's SplatterVault id
  } catch (err) {
    if (err instanceof PlayerTokenError) {
      // token_expired: the client refreshes its token and connects again
      // keys_unavailable: SplatterVault could not be reached to fetch the keys: try again shortly
      // token_invalid: refuse (err.reason says which check failed, for your logs)
    }
    throw err;
  }
}
```

It checks what the API itself checks: the signature, `iss` = `splattervault`, `aud` = `sv-player:<your game id>`
(a token for another of your games is refused), `iat` and `exp` with 30 seconds of clock tolerance, no `nbf`, and the
shape of every claim. Verifying needs no API key (the keys are public), so it also works in a game server that holds
none. With a client at hand: `await sv.verifyPlayerToken(token, { gameId: 42 })`; or the one-off
`verifyPlayerToken(token, { gameId: 42 })`.

What offline verification cannot know:

- **Erased players and changed owners.** The API refuses a token whose player was erased since it was issued
  (`player_deleted`), or whose game moved to another owner (`token_invalid`). Offline, such a token still verifies
  until it expires (at most an hour). Where it matters, ask the API: `sv.store.getPlayer(claims.sub)` answers
  `player_not_found` for an erased player.
- **New sign-in methods.** `claims.amr` holds one sign-in method; a method SplatterVault adds after this SDK version is
  accepted too (the signature still proves SplatterVault issued the token), where the API's own list is closed.
  `splattervault` (Sign in with SplatterVault) means the player approved your game with their SplatterVault account:
  `sub` is still your studio's player id, never the account.

The keys are cached as the answer's `Cache-Control` says, but at least 60 seconds and at most an hour; while
SplatterVault cannot be reached, the last keys keep working for `staleIfErrorSeconds` (default 300) after they
expired, and a failed fetch is not tried again for 10 seconds.

### Grant a store item

```ts
const result = await sv.store.grant(
  playerId, // a SplatterVault player id, or "steam:7656...", "studio:<your id>", ...
  { lines: [{ sku: "trophy_s3", quantity: 1 }, { currency: "GOLD", amount: 100 }], reason: "Season 3 reward" },
  { idempotencyKey: `season3:${playerId}` } // optional: see "Exactly once" below
);
console.log(result.replayed, result.balances);
```

`consume`, `purchase` (with `expectedPrice`), `updateItem` and `reverse` work the same way.

**Exactly once.** Every store change carries an `Idempotency-Key`. By default the SDK makes one per call and sends
the same one, with the same body, on its own retries, so a lost answer never applies a change twice. To stay
exactly-once across your own retries and process restarts too, pass a key derived from your own record
(`reward:${matchId}:${playerId}`): the same key and request again answers the first result with `replayed: true`; the
same key with a different request is `409 idempotency_conflict`.

When a change fails with `err.outcomeUnknown` (no answer, or a 500/502/504, even after the SDK's own retries), it may
have been applied. Send it again **with the same key** (`{ idempotencyKey: err.idempotencyKey }`, the same body), at
once or from a "Retry" button: never call `grant` or `purchase` again without the key, which could apply it twice.

### Write player data

```ts
// Read, then change only what you read (ifVersion): a concurrent change makes it fail with version_conflict.
const { data } = await sv.playerData.get(42, playerId, { stores: ["readonly"], keys: ["settings"] });
const settings = data.readonly?.settings;
await sv.playerData.update(42, playerId, {
  ops: [{ op: "set", store: "readonly", key: "settings", value: { music: false }, ifVersion: settings?.version ?? 0 }]
});

// A counter: no read needed (never sent twice by the SDK; after an unknown outcome you cannot tell if it counted).
await sv.playerData.update(42, playerId, { ops: [{ op: "inc", store: "readonly", key: "xp", by: 50 }] });

// Your game's own data; players read "public" within 30 seconds.
await sv.playerData.updateGameData(42, { ops: [{ op: "set", store: "public", key: "motd", value: "Season 3 is live" }] });
```

Stores: a player's `player` (the game client may write it), `readonly` (only your backend writes it) and `internal`
(players never see it); a game's `public` and `internal`. Writes are all or nothing. `stores` and `keys` may be left
out (everything) but not empty.

**When the answer is lost.** A write that got no answer, a timeout, a 500, 502 or 504 may or may not have been
applied: the error has `outcomeUnknown: true`, and the SDK does not send it again (even with `ifVersion`: the second
send could meet the first one's own new version). The same goes for a write the SDK did resend (only ever after a 408,
429 or 503, which prove nothing was applied) that then meets `version_conflict`: it is reported as code
`outcome_unknown`, never as a plain conflict. To recover, read the key again: if its version moved and the value is
the one you wrote, your write was applied. Never just apply your change again on top. A value that carries its own
mark makes this easy (see `recordWin` in [examples/rewards.ts](examples/rewards.ts), which keeps the ids of the
matches it counted).

### Sign players in from your backend

Use your own accounts and still give players SplatterVault tokens (store, player data):

```ts
const { token, expiresAt, player } = await sv.players.signIn({ gameId: 42, externalId: "user-981", displayName: "Nova" });
// Send token to the game client. The same externalId is always the same player (player.id).
```

### Player servers

Let a player start a server for your game and pay for it from their own SplatterVault account (set up in the game
console, Player servers; use an organization key, on your server only: the key never goes to a browser or a game
client). The player connects once, approves a monthly limit, and your backend then starts, lists and stops their servers.

**Connect flow**

1. Start: your backend makes a link for this player. `playerId` must come from **your own authenticated session**
   (who is signed in to your site), never from the request's query, body or headers: otherwise anyone could connect
   their account to another player. `state` is a random value (16 to 512 characters) that you make for each link and
   tie to **this player's own browser session** (a cookie, or your session store).
2. Send the player's browser to `authorizeUrl` (it works once, for `expiresIn` seconds).
3. The player approves and comes back to your `redirectUri` (one registered for the game) with `code` and `state`.
4. **Check that `state` is the one tied to this player's browser session**: refuse the request when the stored state
   or the returned `state` is missing, or when they differ. Delete the stored state as soon as you read it, whether
   the exchange then succeeds or is refused. Exchange the `code` within 60 seconds (a code works once), then check
   that the returned `playerId` is the player you started the link for.

```ts
import { randomBytes, timingSafeEqual } from "node:crypto";

const REDIRECT_URI = "https://game.example.com/connected";

// 1. Start. `playerId` comes from your authenticated session, never from the request.
const playerId = req.session.playerId;
const state = randomBytes(24).toString("base64url");
req.session.connect = { state, playerId };
const { authorizeUrl } = await sv.players.connect.start({
  gameId: 42,
  playerId,
  playerDisplayName: req.session.displayName,
  redirectUri: REDIRECT_URI,
  state
});
// 2. res.redirect(authorizeUrl)

// 3-4. On your /connected route:
const pending = req.session.connect;
delete req.session.connect; // single use: gone whether the exchange succeeds or is refused
const returned = typeof req.query.state === "string" ? req.query.state : "";
const a = Buffer.from(pending?.state ?? "");
const b = Buffer.from(returned);
if (!pending || a.length === 0 || a.length !== b.length || !timingSafeEqual(a, b) || typeof req.query.code !== "string") {
  return res.status(400).end();
}
const connection = await sv.players.connect.exchange({ code: req.query.code, redirectUri: REDIRECT_URI });
if (connection.playerId !== pending.playerId) return res.status(400).end(); // not the player this link was for
```

**Start, list, stop**

```ts
const status = await sv.players.connection(playerId, { gameId: 42 }); // { connected, spending, canStart, buyUrl, needsCredits }
if (status.canStart) {
  const server = await sv.players.servers.start(playerId, { gameId: 42, serverSizeId: 7, requestedArea: "us-east", idleTimeoutMinutes: 30 });
  // server.id, server.code, server.connection (null until the server has an address: poll list)
}
const servers = await sv.players.servers.list(playerId, { gameId: 42 }); // every running one and the newest 20
await sv.players.servers.stop(playerId, servers[0].id);
```

A player who has not connected is `connected: false`, not an error. `launchArgs` may only hold arguments the game lets
players set; any other flag is `400 bad_launch_args`. The SDK never resends a connect, start or stop by itself.

**`buyUrl` and `needsCredits`**: `connection()` always carries `buyUrl`, a SplatterVault page where the player buys
credits, and `needsCredits`, true when their credits are low. Show the link before they try to start. When a start is
refused with `402 insufficient_credits`, the error carries the same link as `err.buyUrl` (null on every other error);
send the player there. After buying, SplatterVault returns them to the return address you registered for the game.

**Errors** (key on `err.code`): `bad_request`, `bad_launch_args` (400); `invalid_code` (400, the code is unknown,
expired, used or for another `redirectUri`); `unknown_player` (404); `insufficient_credits` (402, with `buyUrl`);
`not_connected`, `spending_off`, `spending_limit_reached`, `game_not_enabled`, `api_key_game_not_allowed`, `banned`
(403); `identity_in_use`, `connected_to_other_player`, `too_many_servers` (409, two running per player per game);
`rate_limited` (429); `off` (503, player servers are switched off).

## Browser games (wss://)

A web page served over https may only open **secure** WebSockets (`wss://`), and a browser checks the server's
certificate. SplatterVault gives each server of a game with **Browser players (secure WebSockets)** turned on (game
console → your game → Configuration → Process Configuration) its own publicly trusted certificate **for its IP
address**, and your game server terminates TLS itself: players connect straight to it, with nothing in between.
The port players join on must carry TCP: in the game's Port Definitions, the `game` port's protocol is **TCP or
Both**. A UDP-only join port gets no certificate and no `url`.

**Your backend** starts or claims the match's server as above, waits for the URL and hands it to the players:

```ts
// A new server may wait a few minutes for its certificate: allow about six.
const ready = await sv.sessions.waitUntilReady(session.id, { requireSecureUrl: true, timeoutMs: 360_000 });
const url = connectionUrl(ready.connection)!; // "wss://203.0.113.10:8100"
// → to each player of the match, with your own ticket; at the match's end: sv.sessions.stop(session.id)
```

- `connection.url` is `wss://<ip>:<port>` (the port players join on). It is an IP address on purpose (the
  certificate is for the IP): use it as it is, and never build one from `host` and `primaryPort` yourself.
  `connectionUrl()` answers it, or null.
- It appears once the server has started the match's game **with** its certificate (the game got `SV_TLS_CERT_FILE`
  and `SV_TLS_KEY_FILE`), and stays while that certificate is valid (`connection.tlsExpiresAt` says until when;
  SplatterVault renews it every few days while the server runs). The answers of `sessions.create()` and
  `serverPools.claim()` have no `url` yet: wait for it with `requireSecureUrl`.
- A warm pool server is offered to claims (and auto-claim) only once its certificate is ready, so a claim stays a
  matter of seconds. A new server gets its certificate while it installs your game and starts the game once it has
  it: up to about two minutes, in rare cases up to about four and a half.
- No `url` comes for a game without Browser players or with a UDP-only join port (`requireSecureUrl` then ends in
  `wait_timeout`), nor while SplatterVault has browser-player support switched off for the platform. In the rare
  case a server cannot get a certificate, it still runs, without TLS: its game is started without the variables and
  the session never gets a `url`. Stop it and start another.

**The game browsers connect to** imports `@splattervault/server/game-server` (no API client, no API key):

```ts
import { createServer } from "node:https";
import { loadTls, watchTls } from "@splattervault/server/game-server";
import { WebSocketServer } from "ws"; // or any WebSocket library that takes a Node.js server

const server = createServer(loadTls()); // reads SV_TLS_CERT_FILE / SV_TLS_KEY_FILE: { cert, key }
watchTls(server); // checks the files every minute; on renewal: server.setSecureContext({ cert, key })
const wss = new WebSocketServer({ server });
wss.on("connection", (socket, req) => { /* check your match ticket, then play */ });
server.listen(port); // the port your launch arguments give the game ({{slavePort}}): connection.primaryPort
```

- `loadTls()` throws a `GameServerTlsError` (`tls_not_configured`) when the variables are not set, e.g. locally:
  check with `tlsFiles()` first and serve plain `ws://` there, or pass `{ certFile, keyFile }` of your own.
- `watchTls(server, { intervalMs, onReload, onError, secureContextOptions })` polls the files (`stat`, which follows
  the symbolic link SplatterVault switches on renewal; `fs.watch` does not see that reliably) and installs a renewed
  certificate for new connections; open connections are untouched. It never throws once started: a transient
  failure (a file briefly unreadable, a renewal read half-way) goes to `onError`, the server keeps its certificate,
  and it tries again. It returns a function that stops it. Pass the server's other TLS options
  (`ciphers`, `minVersion`, ...) as `secureContextOptions`: `setSecureContext` replaces them all.
- The key never leaves the server, and only your game process can read it. **Never bind port 80** in your game
  server (even one that runs as root): SplatterVault uses the server's port 80 to renew the certificate, and a game
  holding it makes renewals fail, so new players cannot connect once the certificate runs out.

See [examples/browser-game-server.ts](examples/browser-game-server.ts) (https + ticket check, `ws` usage in comments)
and [examples/match-server.ts](examples/match-server.ts) (the backend's side).

## Errors

Every refusal is a `SplatterVaultError`:

```ts
import { SplatterVaultError } from "@splattervault/server";

try {
  await sv.store.purchase(playerId, { sku: "sword", currency: "GOLD", expectedPrice: 250 });
} catch (err) {
  if (err instanceof SplatterVaultError) {
    switch (err.code) {
      case "insufficient_funds": /* tell the player */ break;
      case "price_changed": /* show the new price */ break;
      default: throw err;
    }
  }
}
```

| Field | What it is |
|---|---|
| `code` | The API's stable `error` code (`insufficient_funds`, `version_conflict`, `rate_limited`, `player_not_found`…). **Key your handling on it.** The set is open: handle an unknown code by `status`. Null for a session or billing refusal that has neither an `error` nor an `errors[0].code` (see `errorName`); when `errors[0].code` is a lower-case identifier (the voice routes always have one, and an organization key's own limits such as `api_key_game_not_allowed` on the session routes do), `code` takes it. SDK codes: `network_error`, `timeout`, `aborted` (status 0); `invalid_response`, `redirect_not_followed`, `outcome_unknown` (with the answer's status). |
| `status` | The HTTP status; 0 when no answer arrived. |
| `message` | `"<code> (HTTP <status>): <the API's sentence>"`: for logs, not for parsing. |
| `details` | More about some refusals, e.g. `version_conflict`: `[{ store, key, version }]`; `limit_exceeded`: `{ limit, max }`; `banned`: `{ type, scopes }`. |
| `retryAfter` | The answer's `Retry-After`, in seconds, or null. |
| `requestId` | The answer's `x-request-id`: quote it when you contact support. |
| `errorName`, `errors` | The session and billing routes' `{ name, errors }` (e.g. `BAD_REQUEST`). |
| `outcomeUnknown` | True when a write may or may not have been applied (no answer, 500/502/504, a 2xx that is not JSON, an abort mid-send, a resent `ifVersion` write that met a conflict). Always false for reads. |
| `buyUrl` | `insufficient_credits` only (a player server start): the page where the player buys credits. Null otherwise. |
| `idempotencyKey` | The `Idempotency-Key` a store change was sent with (yours or the SDK's): send the change again with it to settle an unknown outcome. |
| `operationId`, `method`, `path`, `attempts`, `body` | What failed, and how many times it was sent. |

`err.is("rate_limited")`, `err.isTransient` (408, 429, 500, 502, 503, 504 or no answer) and `err.isNetworkError` help too. Each
operation's codes are listed in the [Studio API reference](https://splattervault.com/docs/studio).

Rate limits: the studio routes (player sign-in, player data, the store) answer `429 rate_limited` with `Retry-After`
when a key or a player sends too much. The game-server session and billing routes set no rate limit of their own:
they never answer 429 (their transient failures are 500, 502, 503, 504 or no answer). `regions.nearest` and
`regions.areas` (public) are limited per calling address, `regions.readyTimes` to 60 requests a minute per caller, and `regions.playerAreas` / `regions.playerArea` to 500
requests a minute per caller (your key's organization, or your account): their 429 has no code (`code` null, `status`
429) and `retryAfter` from the answer's `X-RateLimit-Reset`.

## Retries, timeouts and cancellation

The SDK sends a request again by itself only when that is **safe**, and only after a transient failure: no answer
(network error or timeout), or HTTP 408, 429, 500, 502, 503 or 504. Never after another 4xx or a redirect.

| Retried after any transient failure | Retried only after 408, 429, 503 | Not retried (a repeat could act twice) |
|---|---|---|
| Every read (GET) | Player-data writes whose every op has `ifVersion` (see "When the answer is lost") | Creating, stopping, deleting, renaming, rescheduling or cancelling a session |
| Store changes (same `Idempotency-Key` and body each time) | | Claiming a pool server |
| Lookups (`playerData.resolve`, `playerData.getMany`, `regions.nearest`) and `playerData.clear` | | Player-data writes without `ifVersion` (e.g. `inc`) |
| Imports (the same rows again change nothing) | | Studio sign-in, erasing a player, the Meta purchase check |
| Voice `mute`, `unmute` and `update` (they set a state) | | Voice `grant`, `revoke`, `kick` and `batch` |

A resent store change that meets `409 idempotency_conflict` can only be meeting its own first send still in progress
(same key, same body), so it is retried too.

- Up to `maxRetries` retries (default 2, at most 20), with exponential backoff and jitter (0.5 s, 1 s, … up to 8 s).
- A `Retry-After` is always honoured, never shortened. One longer than `retry.maxRetryAfterMs` (default 10 s) is not
  waited out: the error is thrown with `retryAfter` set, for you to schedule.
- `timeoutMs` (default 30 s, 1 ms to 2147483647 ms) bounds each attempt, answer included. Creating, claiming, stopping
  or deleting servers gets at least 60 s, imports at least 120 s.
- Numeric options are checked when you set them: NaN, Infinity or out-of-range values throw a `RangeError`.
- Every method takes options last: `{ signal, timeoutMs, maxRetries, headers }` (and `idempotencyKey` for store
  changes). An aborted `signal` ends the call at once, also during a wait, with code `aborted`.

```ts
const sv = new SplatterVault({ maxRetries: 3, timeoutMs: 10_000, retry: { maxRetryAfterMs: 30_000 } });
await sv.billing.getOrgCredits({}, { signal: AbortSignal.timeout(5000) });
```

## Pages

```ts
// A player's store history, newest first, 50 a page.
for await (const page of sv.store.historyPages(playerId)) {
  for (const txn of page.txns) console.log(txn.kind, txn.createdAt);
}

// Erased players, for deleting what YOUR database keeps about them. Save `next` after each page; poll every few minutes.
for await (const page of sv.playerData.erasedPlayerPages(savedCursor ? { cursor: savedCursor } : { since: "2026-11-01T00:00:00Z" })) {
  await deleteFromMyDatabase(page.players.map((p) => p.id));
  savedCursor = page.next;
}
```

## On a SplatterVault game server

A game process that SplatterVault starts gets a few session variables (never the server's own credentials). The
game process imports `@splattervault/server/game-server`, which holds no API client and needs no API key (the main
entry exports `readSessionEnvironment` too):

```ts
import { readSessionEnvironment, tlsFiles } from "@splattervault/server/game-server";

const env = readSessionEnvironment(); // reads process.env
// { onSplatterVault, sessionId, code, gameType, mode, serverName, friendlyName, buildChannel, slavePort }
const tls = tlsFiles(); // { certFile, keyFile } for a game with Browser players, else null (see "Browser games")
```

On a server of its own (a session you created), `sessionId` is the session's id. On a **pool** server `sessionId` is
null (the claim does not set it: use the `sessionId` that `serverPools.claim()` answered) and only `code` is the
claiming match's; `mode`, `serverName` and `friendlyName` are from when the pool server booted.

SplatterVault servers do not set `SLAVE_PORT` today, so `slavePort` is null there. Listen on the port your launch
arguments give the game: `{{slavePort}}` (or `{{port}}`) is the room port the server leased for the session, and
`{{gamePort}}` is the game's configured port. Players are told that same port as the session's
`connection.primaryPort`.

### Voice chat: grants and live changes

For a live session of a game your organization owns, grant voice keys to its players and change them while the match
runs. Today players can join voice only from Unity games on Meta Quest (the voice package `com.splattervault.sdk.voice` is a pilot); there is no PC, phone, browser or Unreal player client yet. The server calls work for every game. Use an organization key, on your backend or an always-on server only (never on a match room, never in a game
client or browser: a player's client gets only its own grant). Every method takes the organization id and the session id
first; a `participantId` is the 16 lower-case hex characters a grant answers with (anything else is refused before
sending).

**Each player's device public key.** With the default voice settings a grant needs the player's device public key, made
by the player's own client and sent to your backend with the match request. In Unity it is `SvVoice.NewDeviceKey()` of the
voice package `com.splattervault.sdk.voice` ([github.com/splattervault/unity-sdk-voice](https://github.com/splattervault/unity-sdk-voice)):
make a new key for every new grant. In a browser it is `(await SvVoice.getDeviceKey()).publicKey` of the voice client
for the web (not published yet), which returns the same stored key every time; that is fine. After an unknown outcome,
send the grant again with the SAME device key: the client never got the first grant. Send the key as `devicePublicKey`. A player without one is refused
in the answer (`ok: false`, `error: "device_key_required"`; a malformed one is `invalid_device_key`) while the call itself
answers 200, so read every entry of `grants`.

```ts
const orgId = 7;
const sessionId = 4211;
// annKey and camKey: the device public keys the two players' clients sent you.
const { grants } = await sv.voice.grant(orgId, sessionId, {
  players: [
    { externalId: "player-1", displayName: "Ann", gameRef: "p1", team: "red", devicePublicKey: annKey },
    { externalId: "caster-1", displayName: "Cam", gameRef: "c1", spectator: true, devicePublicKey: camKey }
  ]
});
for (const g of grants) if (!g.ok) console.warn(`no voice for ${g.externalId}: ${g.error}`); // device_key_required, spectators_full, ...
// Send each ok grant (g.grant) to that player's client; a refused player does not fail the others.
const ann = grants.find((g) => g.ok && g.externalId === "player-1");
if (ann?.ok) {
  await sv.voice.mute(orgId, sessionId, ann.participantId, { scopes: ["team"] }); // no scopes: every room
  await sv.voice.update(orgId, sessionId, ann.participantId, { team: "blue" });
  const { results } = await sv.voice.batch(orgId, sessionId, [{ participantId: ann.participantId, op: "kick", reason: "afk" }]);
  // A refused op is { ok: false, error: { code, message } } in results; it does not throw.
}
```

`mute`, `unmute` and `update` set a state, so the SDK re-sends them after a network failure; `grant`, `revoke`,
`kick` and `batch` are never re-sent by the SDK. When one of those four fails without a clear answer (no answer, a 500,
502 or 504, an answer that is not JSON or empty, an abort while sending), the error has `outcomeUnknown: true`: it may
have been applied. Send it again yourself: a new `grant` for the same player replaces the old one (same `participantId`,
a new key), but note that **a new grant lifts a kick**; for `kick` and `revoke`, a 404 `participant_not_found` on the
repeat means it is already done; a repeated `batch` is safe too (mutes, unmutes and updates change nothing the second
time, a kick that already happened is that op's 404). There is no roster route for a backend.

A 429 (`rate_limited`) means nothing was applied. The budget is per key and per minute (240 players a minute by default;
a grant costs one per player, a batch one per op). The answer should carry `Retry-After`, which is `retryAfter` on the
error; when it is null (no header) wait 60 seconds, then send it again yourself. The SDK re-sends `mute`, `unmute` and
`update` after a 429 with its usual backoff and honours a `Retry-After` of up to 10 s (`retry.maxRetryAfterMs`); when it
gives up, wait as above before you call again.

`batch` takes 1 to 64 ops (`mute`, `unmute`, `kick` or `update`; each op carries its own fields, flat). An `ops` list
outside that size, a `participantId` argument that is not 16 lower-case hex characters, and an `orgId` or `sessionId`
that is not a positive integer throw a `TypeError` and send nothing. The `participantId` inside a batch op is not checked
here: a malformed one comes back as that op's `invalid_participant_id`. A batch op can also come back with
`internal_error`: its outcome is uncertain, so send that op again. On `mute` and `unmute`, `scopes` left out means every room and an empty list is
sent as given and refused (`invalid_scopes`), never "every room". A grant's `scopes` are different: left out or empty opens every room the game allows.

A refusal's `code` is the voice code from the answer (such as `participant_not_found`, `session_not_live`,
`too_many_ops`, `rate_limited`, `voice_disabled` or `grant_conflict`: another grant for the same player was in progress,
send the call again). `update` answers with the rights the player's next token carries now (`channels`), not the rights
you stored; an update issues no new key.

**Scopes.** A grant's `scopes` (the rooms to open: `proximity`, `session`, `team`) are stored with the grant and hold for the life of its voice key: every token from it and every live update stays inside them. Left out or empty means every room the game allows. A live `channels` only works inside the granted scopes (`no_voice_channels` when nothing is left), and `channels: null` goes back to the granted scopes; only a new grant opens more rooms. The examples send no `scopes`.

**Spectators.** Give a place that hears the match but does not speak in it with `spectator: true` (counted apart, up to
the game's `maxSpectators`). A spectator listens to the session room and can talk in the spectators' own room. The
roster carries no spectator flag: your game marks spectators from its own grant list, by the `gameRef` you gave each
player. A spectator's team cannot be changed with `update` (`invalid_team`).

**Browser players.** Marking a player `platform: "web"` is for browser voice, which is not available yet: a grant for a
web player succeeds but joining fails (`voice_web_unavailable`) until it is. Leave it out for now.

A full example: `examples/voice-match-server.ts`.

### Show your player count on an always-on server

On an always-on (Master / API) server, call `reportPlayerCount` whenever the number of players in your game changes,
and at least once a minute. The server's page then shows that count; without it the page shows network connections
only. A count older than 2 minutes is ignored. It needs an always-on server with agent 1.2.0 or later, and does
nothing anywhere else (it is a no-op when `SV_STATUS_FILE` is not set).

```ts
import { reportPlayerCount } from "@splattervault/server/game-server";

setInterval(() => reportPlayerCount(connectedPlayers.size), 30_000); // plus a call when someone joins or leaves
```

It writes `{"players": n, "at": "<time>"}` to the file named by `SV_STATUS_FILE` (a new file renamed into place), throws
a `RangeError` unless the count is a whole number from 0 to 100000, and never throws because of the disk.

## API

| Namespace | Methods |
|---|---|
| `sv.sessions` | `create`, `list`, `get`, `waitUntilReady`, `listMine`, `stop`, `deletePending`, `rename`, `reschedule`, `cancelSchedule` |
| `sv.sessions.subscription` | `create`, `list`, `stop`, `rename`, `reschedule`, `cancelSchedule` (subscription-billed) |
| `sv.serverPools` | `claim`, `list` |
| `sv.regions` | `nearest`, `areas`, `playerAreas`, `playerArea`, `readyTimes` |
| `sv.games` | `getConfigurableArgs` |
| `sv.billing` | `getCredits`, `getCreditStats`, `getOrgCredits`, `getOrgSubscriptions`, `getOrgCreditsById`, `getOrgSubscriptionById`, `getSubscriptions`, `getUsage` |
| `sv.players` | `signIn`, `import`, `erase`, `connection` |
| `sv.players.connect` | `start`, `exchange` |
| `sv.players.servers` | `start`, `list`, `stop` |
| `sv.playerData` | `resolve`, `get`, `update`, `clear`, `getMany`, `writeMany`, `getGameData`, `updateGameData`, `import`, `listErasedPlayers`, `erasedPlayerPages` |
| `sv.store` | `getCatalog`, `getPlayer`, `getHistory`, `historyPages`, `grant`, `consume`, `purchase`, `updateItem`, `reverse`, `syncMetaPurchases`, `importCatalog`, `importHoldings` |
| `sv` | `verifyPlayerToken` |
| functions | `verifyPlayerToken`, `createPlayerTokenVerifier`, `readSessionEnvironment`, `newIdempotencyKey`, `poolClaimConflict`, `connectionUrl` |
| `@splattervault/server/game-server` | `loadTls`, `watchTls`, `tlsFiles`, `readSessionEnvironment`, `GameServerTlsError` |

Each method's documentation names its API operation (`@see POST /store/studio/players/{player}/grants`). Request and
answer types (`ServerSession`, `StoreTxnResult`, `DataOp`, …) are exported, generated from the API's OpenAPI
description; `Schemas`, `components`, `operations` and `paths` hold all of them.

Options of `new SplatterVault(options)`:

| Option | Default | |
|---|---|---|
| `apiKey` | `process.env.SV_API_KEY` | Your organization API key. |
| `baseUrl` | `https://splattervault.com/rest` | https only; http for localhost / 127.0.0.1 / [::1]. |
| `fetch` | `globalThis.fetch` | Any `fetch`-compatible function (proxies, tests). |
| `maxRetries` | `2` | Retries after the first attempt (safe calls only). |
| `timeoutMs` | `30000` | Per attempt. |
| `retry` | `{ baseDelayMs: 500, maxDelayMs: 8000, maxRetryAfterMs: 10000 }` | |
| `userAgent` | | Prefixed to the SDK's User-Agent. |
| `dangerouslyAllowBrowser` | `false` | See "Your API key stays on your servers". |
| `dangerouslyAllowInsecureHttp` | `false` | Allows a plain-http `baseUrl` on another host (the key travels unencrypted). |

### Testing your code

Pass a `fetch` to answer requests yourself, and a `baseUrl` to point the SDK at a local server:

```ts
const sv = new SplatterVault({
  apiKey: "sv_org_test",
  fetch: async (url, init) => new Response(JSON.stringify({ balance: 100 }), { status: 200 })
});
```

## Developing this SDK

```sh
npm install
npm run generate   # src/generated/studio-api.ts from openapi/studio-api.json (or: npm run generate -- <file or URL>)
npm run check      # typecheck, lint, tests, build, then the packed package from ESM and CJS
npm run docs       # API documentation (HTML) into docs/
```

Integration tests run against the local API mock in [`tools/sdk-mock`](tools/sdk-mock/README.md) (Node 18+, no
dependencies, fake test credentials; it never calls SplatterVault) when `SV_MOCK_URL` is set:

```sh
node tools/sdk-mock/server.mjs --port 8787 &     # or, in its own terminal: npm run mock
SV_MOCK_URL=http://127.0.0.1:8787/rest npm test   # every test, including the integration suite
npm run mock:selftest                            # the mock's own check against openapi/studio-api.json
```

## License

[MIT](LICENSE)
