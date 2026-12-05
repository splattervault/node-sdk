"use strict";
const sdk = require("@splattervault/server");
const run = require("./shared.cjs");

const gameServer = require("@splattervault/server/game-server");

const resolved = require.resolve("@splattervault/server");
if (!resolved.endsWith("/dist/index.cjs")) throw new Error(`cjs resolved ${resolved}`);
if (!require.resolve("@splattervault/server/game-server").endsWith("/dist/game-server.cjs")) throw new Error("cjs resolved game-server elsewhere");
run(sdk, "cjs", gameServer).catch((err) => {
  console.error(err);
  process.exit(1);
});
