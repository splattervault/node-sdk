// The checks both consumer smoke tests run against the INSTALLED package (passed in, ESM or CJS).
"use strict";
const assert = require("node:assert/strict");
const { createHash, generateKeyPairSync, randomBytes, sign } = require("node:crypto");

function token(privateKey, kid, now) {
  const b64 = (v) => Buffer.from(JSON.stringify(v)).toString("base64url");
  const claims = {
    iss: "splattervault", aud: "sv-player:42", sub: "8f14e45f-ceea-467f-a8f1-2a0e3f5b1c9d", scope: "org:7", game: 42,
    gk: "my-game", org: 7, amr: ["studio"], iat: now, exp: now + 3600, jti: randomBytes(16).toString("base64url")
  };
  const input = `${b64({ alg: "EdDSA", typ: "JWT", kid })}.${b64(claims)}`;
  return `${input}.${sign(null, Buffer.from(input), privateKey).toString("base64url")}`;
}

// The game-server entry (@splattervault/server/game-server): no API client, TLS helpers that refuse clearly.
function checkGameServer(gs, label) {
  assert.deepEqual(Object.keys(gs).filter((k) => k !== "default" && k !== "__esModule").sort(), [
    "GameServerTlsError", "MAX_REPORTED_PLAYERS", "TLS_CERT_FILE_ENV", "TLS_KEY_FILE_ENV", "loadTls", "readSessionEnvironment",
    "reportPlayerCount", "tlsFiles", "watchTls"
  ], `${label}: game-server exports`);
  assert.equal(gs.tlsFiles({}), null);
  assert.throws(() => gs.loadTls({ env: {} }), (e) => e instanceof gs.GameServerTlsError && e.code === "tls_not_configured");
  assert.equal(gs.readSessionEnvironment({ SESSION_ID: "7", CODE: "AB", GAME_TYPE: "PPG" }).sessionId, 7);
}

module.exports = async function run(sdk, label, gameServer) {
  checkGameServer(gameServer, label);
  const { SplatterVault, SplatterVaultError, PlayerTokenError, verifyPlayerToken, readSessionEnvironment, SDK_VERSION, OPERATIONS, connectionUrl } = sdk;
  assert.equal(typeof SplatterVault, "function", `${label}: SplatterVault`);
  assert.match(SDK_VERSION, /^\d+\.\d+\.\d+/);
  assert.equal(Object.keys(OPERATIONS).length, 53);

  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith("/store/studio/catalog")) {
      return new Response(JSON.stringify({ error: "store_not_enabled", message: "The store is off." }), { status: 404, headers: { "x-request-id": "req-12345678" } });
    }
    return new Response(JSON.stringify({ id: 0, balance: 12.5 }), { status: 200, headers: { "content-type": "application/json" } });
  };
  const sv = new SplatterVault({ apiKey: "sv_org_smoke", baseUrl: "http://127.0.0.1:1/rest", fetch });
  const credits = await sv.billing.getCredits();
  assert.equal(credits.balance, 12.5);
  assert.equal(calls[0].url, "http://127.0.0.1:1/rest/credits");
  assert.equal(new Headers(calls[0].init.headers).get("x-api-key"), "sv_org_smoke");

  const err = await sv.store.getCatalog().catch((e) => e);
  assert.ok(err instanceof SplatterVaultError, `${label}: instanceof SplatterVaultError`);
  assert.ok(err instanceof Error);
  assert.equal(err.code, "store_not_enabled");
  assert.equal(err.status, 404);
  assert.equal(err.requestId, "req-12345678");

  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const x = String(publicKey.export({ format: "jwk" }).x);
  const kid = createHash("sha256").update("sv player token kid v1\n").update(Buffer.from(x, "base64url")).digest().subarray(0, 8).toString("hex");
  const keys = { keys: [{ kty: "OKP", crv: "Ed25519", x, kid, alg: "EdDSA", use: "sig" }] };
  const now = Math.floor(Date.now() / 1000);
  const claims = await verifyPlayerToken(token(privateKey, kid, now), { gameId: 42, keys });
  assert.equal(claims.sub, "8f14e45f-ceea-467f-a8f1-2a0e3f5b1c9d");
  const refused = await verifyPlayerToken(token(privateKey, kid, now), { gameId: 43, keys }).catch((e) => e);
  assert.ok(refused instanceof PlayerTokenError);
  assert.equal(refused.reason, "audience");

  assert.equal(readSessionEnvironment({ SESSION_ID: "7", CODE: "AB", GAME_TYPE: "PPG" }).sessionId, 7);
  assert.equal(connectionUrl({ url: "wss://203.0.113.10:8100" }), "wss://203.0.113.10:8100");
  assert.equal(connectionUrl({ host: "203.0.113.10", primaryPort: 8100 }), null);
  // A public route goes without the API key.
  const before = calls.length;
  await sv.regions.nearest(["198.51.100.23"]);
  assert.ok(calls[before].url.endsWith("/regions/nearest"));
  assert.equal(new Headers(calls[before].init.headers).get("x-api-key"), null);
  // The region areas: public, but with a gameKey the key goes too (a private game's own regions).
  await sv.regions.areas();
  await sv.regions.areas({ gameKey: "my-game" });
  assert.equal(calls[before + 1].url, "http://127.0.0.1:1/rest/regions/areas");
  assert.equal(new Headers(calls[before + 1].init.headers).get("x-api-key"), null);
  assert.equal(calls[before + 2].url, "http://127.0.0.1:1/rest/regions/areas?gameKey=my-game");
  assert.equal(new Headers(calls[before + 2].init.headers).get("x-api-key"), "sv_org_smoke");
  console.log(`${label}: ok (${SDK_VERSION})`);
};
