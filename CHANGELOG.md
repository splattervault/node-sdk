# Changelog

All notable changes to `@splattervault/server` are listed here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the package uses [semantic versioning](https://semver.org/);
while it is 0.x, a minor version may change the API.

## [Unreleased]

## [0.11.0] - 2026-12-24

Tested on Node 26: unit tests, the mock integration tests, build and smoke test, and the voice calls (grant, mute, unmute, move, kick, batch, revoke) against the live API.

### Added

- `sv.voice` (`grant`, `revoke`, `mute`, `unmute`, `kick`, `update`, `batch`): voice chat for a live session of a game
  your organization owns. Today players can join voice only from Unity games on Meta Quest (the voice package `com.splattervault.sdk.voice` is a pilot); there is no PC, phone, browser or Unreal player client yet. The server calls work for every game. Grant voice keys to players (`devicePublicKey` from the player's own client, required by default
  voice settings; `spectator: true` for a place that hears the match and talks only in the spectators' room), then mute,
  move, kick or revoke them while the match runs. Browser voice (`platform: "web"`) is not available yet. `mute`, `unmute` and `update` are
  re-sent after a network failure; `grant`, `revoke`, `kick` and `batch` never are. A `participantId` that is not 16
  lower-case hex characters, an `orgId` or `sessionId` that is not a positive integer, and a `batch` of 0 or more than
  64 ops are refused with a `TypeError` before anything is sent. `batch` hands back a refused op as an entry of
  `results`, without throwing. New types: `VoiceGrantRequest`, `VoiceGrantResponse`, `VoiceBatchAnswer`,
  `VoiceBatchOutcome` and the rest of the voice schemas. Example: `examples/voice-match-server.ts`.
- A voice grant's `scopes` are stored with the grant and limit the player for its whole life (every token and live `update`): left out or empty is every room the game allows, a live `channels` only works inside them and `channels: null` goes back to them.

### Changed

- `SplatterVaultError.code` now carries `errors[0].code` when the answer has no `error` string and that code is a
  lower-case identifier. This applies to every route, not only voice (the voice routes' refusals, such as
  `participant_not_found`, are the ones that always have it). `errorName` and `errors` are unchanged; an answer whose
  `errors` have no `code` still leaves `code` null. It also covers the session routes: an organization key's own limits
  (`api_key_game_not_allowed`, `api_key_rate_limit`) used to give a null `code` and now give theirs.
- A 2xx answer that is not JSON (`invalid_response`) to a write now has `outcomeUnknown: true`: the write may have been
  applied but its answer is lost. Before, only a missing answer, a 500, 502 or 504 and an abort set it.
- Types: `PlatformError.errors[]` items now have an optional `code: string`.
- The generated descriptions of `autoDestroyOnProcessExit` (`sessions.createCredit`'s request and the pool claim's request) now match the API: left out or null is the game's setting, else false; when false a session keeps running after the process exits until it is stopped, `idleTimeoutMinutes` passes or a silent-server check (about 30 minutes) ends it; sessions on a pool or container server always end when the process exits. The API already behaves this way; only the text and types changed.
- Regenerated from the current studio spec, which also updates the generated doc comments and types of
  `sessions.stopCredit`, `sessions.stopSubscription`, `sessions.deletePending`, `regions.areas`, `regions.readyTimes`,
  `regions.playerAreas`, `PlatformError` and `StopCreditSessionAnswer`.

## [0.10.0] - 2026-12-20

### Added

- `regions.playerAreas` and `regions.playerArea`: each row (`PlayerArea`) gains `vpn: boolean`, true when the address
  belongs to a network on SplatterVault's list of VPN providers, hosting and cloud networks and some Tor networks. It is
  a hint, not proof: some home and business connections on those networks answer true, false only means the network is
  not on the list or the address cannot be checked, and the list may change; do not block or kick a player on it alone.
  It is reported on its own, whatever `located` says; a player on a VPN is placed by the VPN's exit, so their area may
  not be where they are. Send each player's own address, never a proxy's, relay's or load balancer's. An API from
  before the field was added leaves it out (`undefined` at runtime, despite the type): treat anything but `true` as
  false. The SDK mock answers `vpn: true` for 203.0.113.200 to 203.0.113.254 (still placed).

### Changed

- Regenerated from the current studio spec (`PlayerArea.vpn`), which also brings the generated doc comments of
  `sessions.deletePending` and `ServerSession.serverSize.creditsPerMinute` up to the spec synced after 0.9.0.

## [0.9.0] - 2026-12-19

### Added

- `sv.sessions.deletePending(sessionId)` (`DELETE /subscriptions/sessions/{sessionId}`, `sessions.deletePending`):
  deletes a session that has not started yet, status Pending or Scheduled, of any type (credit sessions included). Use
  it to clean up a session you no longer need before it is Active, since `stop` refuses one that is not Active with
  400 "Can only stop active sessions". The session ends Not Active and SplatterVault releases its server; nothing ran
  for a Scheduled session (`sv.sessions.cancelSchedule` is the alternative for one). Answers `DeleteSessionAnswer`
  (`message`, `session`); refuses with 400 "Can only delete pending or scheduled sessions" (read the session: Active,
  stop it; Not Active, it already ended, for example an earlier delete whose answer was lost), 403 and 404. An
  organization key needs Stop own sessions (`org:stop_own_sessions`, its own sessions) or Stop sessions
  (`org:stop_sessions`). Never retried by the SDK, like `stop`.
- Type `DeleteSessionAnswer`.

### Changed

- Regenerated from the current studio spec: `ServerSession.serverSize` gains `listCreditsPerMinute` and
  `discountPercent` (an organization's discount on a game).

## [0.8.1] - 2026-12-16

### Fixed

- `sessions.waitUntilReady`: when the wait ran out, its last status check was sent with only the few ms left and
  failed at once, so the wait threw `timeout: no answer from SplatterVault within 1 ms` (a `SplatterVaultError`) instead
  of saying the server was not ready in time. A timeout or other transient failure at the deadline now rejects with
  `SessionWaitError` `wait_timeout`, keeping the last status read (`(last status: Active, …)`, or
  `(no status read: …)` when none was), with the failed check as `cause`. Code that matched `code === "timeout"` on
  this path should match `wait_timeout` instead.

## [0.8.0] - 2026-12-13

### Added

- Player servers: a player connects their SplatterVault account to your game and pays for servers you start for them.
  `sv.players.connect.start` / `connect.exchange` (`POST /studio/player-connect`, `/exchange`),
  `sv.players.connection(playerId, { gameId })`, and `sv.players.servers.start` / `list` / `stop`. Organization key,
  server-side only. The README has the connect flow (check that `state` is tied to the player's browser session, then
  exchange within 60 seconds).
- `buyUrl` (a page where the player buys credits) and `needsCredits` (true when their credits are low) on the
  connection answer, and `SplatterVaultError.buyUrl` on a `402 insufficient_credits` refusal (null on every other
  error).
- Types `PlayerConnectStartRequest`, `PlayerConnectStarted`, `PlayerConnectExchangeRequest`, `PlayerConnection`,
  `PlayerConnectionStatus`, `PlayerServerSpending`, `PlayerServerStartRequest`, `PlayerServerStarted`,
  `PlayerServerSummary`, `PlayerServerStopped`.

## [0.7.0] - 2026-12-12

### Added

- `reportPlayerCount(count)` (also from `@splattervault/server/game-server`): tells an always-on server how many players
  are in your game, by writing `SV_STATUS_FILE`. No-op without that variable; `RangeError` unless `count` is a whole
  number from 0 to 100000. Needs an always-on server with agent 1.2.0 or later.

## [0.6.0] - 2026-12-09

### Added

- `sv.regions.readyTimes({ gameKey | gameTypeConfigId, organizationId?, serverSizeId?, live? })`:
  `GET /regions/ready-times`, the typical time from starting a session to the game being ready, per region. A region
  that is not DigitalOcean's and has too little data (the Vultr cities, including the Latin America ones) carries
  `estimatedSeconds` with `estimated: true`. Types `ReadyTimesAnswer`, `RegionReadyTime`, `ReadyTimesQuery`,
  `ReadyTimesGame`.
- The `latam` area (Latin America: São Paulo, Mexico City, Santiago; sessions only) is documented in the README, and
  the mock lists it for its test game.

### Changed

- `sv.regions.playerAreas()` / `playerArea()` take up to 8 areas in `options.areas` (was 7), so every area, `latam`
  included, can be listed. Without `areas`, the API lists `latam` only while one of its cities is switched on. A
  player's `region` is the area's nearest DigitalOcean region; only in `latam` is it a Vultr city. The mock accepts
  `latam` in `areas` and includes it by default.

## [0.5.0] - 2026-12-08

Sign in with SplatterVault. Players can now sign in to a game with their SplatterVault account (the game shows a code,
the player approves it on the SplatterVault website; or a browser game redirects them there). Game clients do that
through the engine SDKs or plain `fetch`; this package only verifies the tokens, so it gains no method.

### Added

- `PlayerSignInMethod` includes `"splattervault"`: `claims.amr` of a token from a SplatterVault sign-in (and from its
  refreshes). `sub` is still the studio's player id, never the SplatterVault account. The verifier already accepted
  any method; this only names it.
- Generated types (`src/generated/studio-api.ts`) for the three new player operations
  (`POST /player-auth/splattervault/activation`, `/activation/poll`, `/token`), their request and answer schemas, and
  `IdentityProvider` with `splattervault`. They are game-client (no credential) operations: no SDK method.

### Changed

- `tools/sdk-mock` 0.3.0 (the same files as the Unity SDK's `Tools~/sdk-mock` and the Godot and Unreal SDKs' `tools/sdk-mock`;
  it keeps the player-areas route of 0.4.0): the Sign in with SplatterVault routes
  (start, poll with pending / `slow_down` / denied / expired, the code exchange with PKCE), the controls
  `/__mock/activation` (list, `approve`, `deny`, `expire`), `/__mock/authorize` and `/__mock/splattervault/disconnect`,
  a short-interval option (`--activation-interval`, or `activationInterval` in `/__mock/config`), and refresh by the
  sign-in's own method (a SplatterVault refresh token keeps `amr` splattervault and works with email sign-in off; with
  Sign in with SplatterVault switched off its renewals are paused: 403 `sign_in_paused`, the sign-in kept);
  it answers as the API's code does (a declined code says so first, `slow_down` also for an approved code and without moving the poll clock, an approval that can no longer sign in is declined, the code exchange wants exactly the redirect URI the code was made for), and a disconnect, an unlink of `splattervault` or an erase end what the account gave the player. Its self-test covers them.
- The integration tests verify a SplatterVault sign-in's token and its refreshed token offline (`amr` splattervault).
- Docs: the player-areas lookup (`POST /regions/player-areas`) now allows 500 requests a minute per caller (it was 120).

### Notes

- `openapi/studio-api.json` is the API's generated description (`npm run generate -- <the API's studio.openapi.json>`),
  and `src/generated/studio-api.ts` is generated from it. Re-synced on 2026-12-08 from the API that serves both player
  areas and Sign in with SplatterVault (besides the three operations: `sign_in_paused` on `POST /player-auth/refresh`,
  the per-address cap on pending codes, and the player-areas limit of 500 requests a minute).

## [0.4.0] - 2026-12-08

Player areas. Follows the Studio API description with `POST /regions/player-areas`.

### Added

- `regions.playerAreas(playerIps, { areas? })` (`POST /regions/player-areas`): places 1 to 100 addresses in areas by
  GeoIP, one row per address in request order (`ip`, `located`, `area`, `region`, `countryCode`); an unplaced address
  gets `located: false`, the first listed area and a null `region` and `countryCode`. Needs your API key; a safe read
  (retried). Limited to 120 requests a minute per caller (your key's organization, or your account), so batch up to
  100 addresses a call. `regions.playerArea(ip, { areas? })` does it for one address.
- Types `PlayerAreasRequest`, `PlayerAreasAnswer`, `PlayerArea`; `MAX_PLAYER_AREA_IPS` (100).

### Changed

The regenerated types follow the rest of the current Studio API description too (descriptions and optional fields
only; no method changes):

- `OrgCreditStats` (`billing.getOrgCredits`, `billing.getOrgCreditsById`) gains the auto-buy settings:
  `autoBuyAmountUsd`, `autoBuyMinAmountUsd`, `autoBuyMaxAmountUsd`, `autoBuyPricing` (`rule`, `rateCents`,
  `rateCredits`, `dollarsPerCredit`), `autoBuyMonthlyCapUsd` and `autoBuySpentThisMonthUsd`; `autoBuyPack` is now described (what each
  auto-buy charges, at the organization's amount, and the credits it grants).
- `serverPools.claim`'s 409 lists two more messages: an idle server on a stale build snapshot, or booted with an older
  log parser config, was drained (no fresh server is idle: start a session).
- The Regions tag and the API description name `POST /regions/player-areas` and its per-caller limit.

## [0.3.0] - 2026-12-06

Region areas. Follows the Studio API description with `GET /regions/areas`, `ServerSession.requestedArea` and the
`area` of each region row.

### Added

- **Region areas.** A session create's `region` may now be an area id (`us-east`, `us-central`, `us-west`, `europe`,
  `southeast-asia`, `south-asia`, `oceania`) besides a region code or `AUTO`: the best available region in that area
  (a free warm pool server there first), and the server never starts outside it. `region` on the session is always the
  real region; `requestedArea` is the area asked for (null otherwise).
- `regions.areas({ gameKey?, for? })` (`GET /regions/areas`): the areas a session (`for: "sessions"`, the default) or a
  pool (`for: "pools"`) can name, each with its regions. A public route; the API key is sent only with a `gameKey`,
  so a private game's own regions show (new `keyOptional` flag on `OPERATIONS` entries).
- Types: `RegionArea`, `RegionAreasAnswer`, `RegionAreasQuery`, `NearestRegion`; `area` on `regions.nearest` rows.

### Changed

- A pool's `region` may be an area id: the README and `examples/match-server.ts` match a pool by its region, else by
  the area covering it.
- README: declare a ticket launch argument Hidden (a user-configurable value is returned in session listings), and
  browser games use `connection.url` only, never `connection.host`.

## [0.2.0] - 2026-12-05

Browser games (`wss://`) and matches near their players. Follows the Studio API description with secure WebSocket
connection details, the full pool-claim body, `GET /server-pools` and `POST /regions/nearest`.

### Added

- **Browser games.** `connectionUrl(connection)` answers a session's `wss://<ip>:<port>` (`connection.url`) or null; it
  never builds a URL itself (the certificate is for the server's IP, and only SplatterVault knows when it holds a
  valid one). `sessions.waitUntilReady(id, { waitForConnection: true })` also waits until the connection has its
  `host` and `primaryPort` (a claimed pool server running a room-port game learns its port after the claim), and
  `{ requireSecureUrl: true }` until it has its `url`. A `wait_timeout` message now says what was still missing.
- **`@splattervault/server/game-server`**, a second entry for the game process (no API client, no API key, no
  dependencies): `loadTls()` reads `SV_TLS_CERT_FILE` / `SV_TLS_KEY_FILE` into `{ cert, key }` for
  `https.createServer()` (a `GameServerTlsError` `tls_not_configured`, `tls_unreadable` or `tls_invalid` otherwise);
  `watchTls(server, { intervalMs, onReload, onError, secureContextOptions })` polls the files (the renewal switches a
  symbolic link, which `fs.watch` misses) and calls `server.setSecureContext()` with each renewed certificate, never
  throwing on a transient failure (it keeps the certificate it has and tries again), and returns a stop function;
  `tlsFiles()` answers the two paths or null; `readSessionEnvironment()` is exported here too. Like the main entry,
  its `import` and `require` load one copy.
- `serverPools.list()` (`GET /server-pools`, org:view_pools): your organization's pools with their `region`, `status`
  and `autoClaim`.
- `regions.nearest(playerIps)` (`POST /regions/nearest`): the regions ranked for a match's players, the rule region
  `AUTO` uses. A public route: the SDK sends it **without** the API key (new `public` flag on `OPERATIONS` entries);
  `MAX_PLAYER_IPS` (32) is checked before sending. Retried like a lookup.
- Types `ServerPool`, `NearestRegionsRequest`, `NearestRegionsAnswer`, `ListServerPoolsQuery`.

### Changed (types, from the API description)

- `SessionConnection` gains `url` and `tlsExpiresAt` (and the primary port's `ports` entry its `url`). The url
  appears once the server has started the match's game with its certificate, so the answers of `sessions.create()`
  and `serverPools.claim()` (`PoolClaimAnswer.connection`) have none yet: wait with `requireSecureUrl`.
- `PoolClaimRequest` lists every field the claim accepts: `idleTimeoutMinutes`, `scheduledEndTime`, `presetId`,
  `argOverrides`, `configFileOverrides`, `autoDestroyOnProcessExit`, `isLive`, `shareConnectionInfo`, `streamUrl`,
  `shareTargets`, `organizationId`; `ttlSeconds` is described correctly (how long the server stays reserved while the
  claim runs; it never ends a match). Code that passed these fields with a cast can drop it.
- `CreateCreditSessionRequest.serverSizeId`'s description (no type change).

### Changed

- **Node.js 20 or later** (`engines` `>=20`; was 18, which is past its end of life). CI runs Node 20, 22, 24 and 26;
  the build targets Node 20.
- The 429 of the API's per-address rate limiter (`{ success: false, error: "<sentence>" }`, `X-RateLimit-Reset`, no
  `Retry-After`) is read as a message, not a code (`code` null), and `retryAfter` comes from `X-RateLimit-Reset`.

### Documentation

- README: "Give a match a dedicated server" now starts the session near the players (region `AUTO` + `playerIps`,
  which also takes a warm server from your auto-claim pools in that region), passes your own match ticket as a launch
  argument, waits with `waitForConnection`, sets `idleTimeoutMinutes` / `scheduledEndTime` as safety stops and stops
  the session at the match's end; claiming a pool yourself is its own part. New "Browser games (wss://)" section:
  the join port must be TCP or Both (a UDP-only one gets no certificate and no `url`); never bind port 80 in your
  game server (the server renews its certificate on it); the url appears when the server starts the match's game
  with its certificate, not in a create or claim answer; a warm pool server is offered once its certificate is ready,
  and a new server waits up to about two minutes for it (in rare cases about four and a half), so the README
  waits with `requireSecureUrl` and a six-minute `timeoutMs`.
- `examples/match-server.ts` (claim-or-create, `nearestPool()` from `regions.nearest` + `serverPools.list`, browser
  URL, `endMatch`) and a new `examples/browser-game-server.ts` (https + `loadTls` / `watchTls`, a match-ticket check
  that answers a refused request with an empty `403`, `ws` shown in comments: the SDK has no dependencies). Both are
  exercised by the tests.

## [0.1.2] - 2026-11-16

Where players join a session. Types and documentation only: no code change, and nothing that worked before changes.

### Changed (types, from the API description)

- `SessionConnection` lists `ports` (`{ id, label, port, protocol? }[]`) and `instructions` (`{ summary?, steps? } | null`),
  which the API already sent, and every field has a description. `primaryPort` is the port players join on: the
  session's room port for a game launched with `{{slavePort}}` or `{{port}}` in a launch argument (null until the
  server has started the room), otherwise the game's configured "game" port (for example 25565 for Minecraft Java).
- `ServerSession.slavePort` is described as the room port the server gave the session (8100 and up), which only
  games launched with `{{slavePort}}` listen on; `ServerSession.connection` and `PoolClaimAnswer.connection` say
  when they are null. `sessions.get` (`GET /game-sessions/{id}`, also with `slim`) answers `connection`.

### Documentation

- README and `examples/match-server.ts`: a pool claim's `connection.primaryPort` is null for a game launched with the
  room port (the server starts the room after the claim), so the examples wait with `sessions.waitUntilReady` and
  read the session's `connection` unless the claim answer already has the port. Send players to `connection.host` and
  `connection.primaryPort`, not `slaveIp` and `slavePort`.
- `readSessionEnvironment()`: SplatterVault servers do not set `SLAVE_PORT` today, so `slavePort` is null there; a
  game server listens on the port its launch arguments give it (`{{slavePort}}` / `{{port}}` for the session's room
  port, `{{gamePort}}` for the game's configured port). The docs used to call it "the base game port".
- `sessions.get` and `serverPools.claim` doc comments say the same.

## [0.1.1] - 2026-11-15

Follows the corrected Studio API description (API main c002ca7f, https://splattervault.com/docs/studio/swagger.json).

### Added

- `poolClaimConflict(err)`: tells a `serverPools.claim` 409 apart by the API's message: `"no_warm_server"` (none idle:
  start a session instead) or `"busy"` (the "— retry" messages: contention; trying the claim again shortly is safe;
  nothing was claimed). The SDK still never retries a claim itself (it starts servers). The README and
  `examples/match-server.ts` show the fallback.

### Changed (types, from the API description)

- `CreditBalance`: `createdAt` and `updatedAt` are now `string | null` (an organization API key's answer has null
  dates); new fields `availableBalance`, `graceExpiresAt` (`string | null`) and `user` (an object, or null; null for
  an organization key). Code that assigned `createdAt` to a non-null `string` must now handle null. The SDK itself
  never reads these fields.
- Every GET operation's parameters now list an optional `If-None-Match` header, and its answers `ETag`, `304` and
  `x-request-id` headers (`components["headers"]["RequestId"]`); `serverPools.claim` lists its `409` answer. Request
  and answer bodies are unchanged apart from `CreditBalance`.

### Documentation

- The game-server session and billing routes never answer 429 (the API sets no rate limit on them): said so in the
  README and on `Sessions` / `Billing`; only the studio routes answer `429 rate_limited`.
- Conditional requests: every GET documents ETags, but the SDK never sends `If-None-Match` itself, so it never meets
  a 304; if you send one in `headers`, it adds `Cache-Control: max-age=0` and a 304 rejects with status 304 (as in
  0.1.0). The contract test now checks exactly that instead of "no operation documents ETags".

## [0.1.0] - 2026-11-15 (preview)

The first release: the Studio API's server operations (organization API key) for Node.js 18 and later.

### Added

- `SplatterVault` client with the API key from `apiKey` or `SV_API_KEY`; refuses to start in a browser, a web
  worker or React Native unless `dangerouslyAllowBrowser`; never shows the key in logs, `util.inspect`, JSON or errors.
- Game-server sessions: `sessions.create/list/get/listMine/stop/rename/reschedule/cancelSchedule`, the same for
  subscription-billed sessions under `sessions.subscription`, `serverPools.claim`, `games.getConfigurableArgs`, and
  `sessions.waitUntilReady` (polls until the game is ready; `SessionWaitError` with `session_ended` / `wait_timeout`).
- Billing: `billing.getCredits/getCreditStats/getOrgCredits/getOrgSubscriptions/getOrgCreditsById/getOrgSubscriptionById/getSubscriptions/getUsage`.
- Player sign-in from your backend: `players.signIn/import/erase`.
- Player data: `playerData.resolve/get/update/clear/getMany/writeMany/getGameData/updateGameData/import/listErasedPlayers`
  and the `playerData.erasedPlayerPages` page iterator.
- Store: `store.getCatalog/getPlayer/getHistory/grant/consume/purchase/updateItem/reverse/syncMetaPurchases/importCatalog/importHoldings`
  and the `store.historyPages` page iterator. Store changes send an `Idempotency-Key` (made per call, reused on
  retries, or yours with `{ idempotencyKey }`; `null` makes one, so `err.idempotencyKey` can be passed straight back).
- Offline player-token verification: `verifyPlayerToken`, `createPlayerTokenVerifier`, `sv.verifyPlayerToken`
  (Ed25519 with `node:crypto`; the JWKS from `GET /player-auth/keys` cached per its Cache-Control, at least 60 s and
  at most an hour, fetched again on an unknown key id, stale keys usable 300 s while the API is unreachable; the API's
  own checks plus your game id; sign-in methods added later are accepted).
- `readSessionEnvironment()` for game processes started by SplatterVault.
- `SplatterVaultError` with `status`, `code`, `message`, `details`, `retryAfter`, `requestId` (both API error shapes),
  `outcomeUnknown` (a write that may or may not have been applied) and `idempotencyKey` (the key a store change was
  sent with, to resend it exactly once).
- Retries for safe calls only, on network errors, timeouts, 408, 429, 500, 502, 503 and 504, honouring `Retry-After`,
  with jittered exponential backoff: reads, lookups, imports and `clear`; store changes with the same Idempotency-Key
  and body (also after a resend meets its own in-progress `idempotency_conflict`); player-data writes whose every op
  has `ifVersion` only after 408, 429 or 503 (never after an unknown outcome; a resend that meets `version_conflict` is
  `outcome_unknown`). Per-attempt timeouts; `AbortSignal` support.
- Safety: redirects are never followed (`redirect_not_followed`), so the API key never goes to another address; plain
  http only for loopback hosts (or `dangerouslyAllowInsecureHttp`), for the API and the player-token keys alike;
  numeric options validated (NaN, Infinity and out-of-range values throw); `.` and `..` path parameters and empty
  `stores` / `keys` lists refused; the SDK refuses to start in Electron and NW.js as in browsers.
- One copy for `import` and `require` (the ES module entry re-exports the CommonJS build): `instanceof` holds across
  both, and the key cache is shared.
- Request and answer types generated from the Studio API's OpenAPI description (`npm run generate`).
- ESM and CommonJS builds with type declarations; no runtime dependencies.

### API description

- `openapi/studio-api.json` is the corrected Studio API description: `StoreHoldingsImportRequest.rows[].balances` is
  `{ [currency code]: amount }` (an integer of at least 0 per code), not a list of `{ currency, amount }`. The
  generated type changed accordingly (`balances?: { [key: string]: number }`).
- `ServerSession` now lists `ready`, `readyAt` and `readyDeadlineAt` (optional; the times nullable), so `ReadySession`
  is an alias of `ServerSession`.
- Its code samples now name the key variable `SV_API_KEY`.
