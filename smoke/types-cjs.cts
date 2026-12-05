import sdk = require("@splattervault/server");
import gameServer = require("@splattervault/server/game-server");

const sv = new sdk.SplatterVault({ apiKey: "sv_org_x" });
export async function typed(): Promise<number> {
  const pool = await sv.serverPools.claim(12, { mode: "Ranked" });
  const page: sdk.ErasedPlayersPage = await sv.playerData.listErasedPlayers({ cursor: "c" });
  void page;
  return pool.sessionId;
}
export function tls(): sdk.ServerPool[] | gameServer.TlsCredentials | null {
  return gameServer.tlsFiles() ? gameServer.loadTls() : null;
}
