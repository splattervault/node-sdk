import {
  connectionUrl,
  SplatterVault,
  SplatterVaultError,
  type PlayerTokenClaims,
  type RegionArea,
  type ServerSession,
  type StoreTxnResult
} from "@splattervault/server";
import { createServer } from "node:https";
import { loadTls, watchTls, type TlsReloadInfo } from "@splattervault/server/game-server";

const sv = new SplatterVault({ apiKey: "sv_org_x" });
export async function typed(): Promise<[ServerSession, StoreTxnResult, PlayerTokenClaims]> {
  const session = await sv.sessions.create({ gameTypeConfigKey: "g", region: "NYC3" });
  const txn = await sv.store.grant("p", { lines: [{ currency: "GOLD", amount: 1 }] }, { idempotencyKey: "k" });
  const claims = await sv.verifyPlayerToken("t", { gameId: 42 });
  // @ts-expect-error an unknown store is refused by the types
  await sv.playerData.update(1, "p", { ops: [{ op: "set", store: "nope", key: "k", value: 1 }] });
  return [session, txn, claims];
}
export const isErr = (e: unknown): e is SplatterVaultError => e instanceof SplatterVaultError;

export async function browserMatch(): Promise<string | null> {
  const { regions } = await sv.regions.nearest(["198.51.100.23"]);
  const pools = await sv.serverPools.list();
  const session = await sv.sessions.create({ gameTypeConfigKey: "g", region: regions[0]?.slug ?? "AUTO", playerIps: ["198.51.100.23"] });
  void pools;
  const ready = await sv.sessions.waitUntilReady(session.id, { waitForConnection: true, requireSecureUrl: true });
  const url: string | undefined = ready.connection?.url;
  void url;
  return connectionUrl(ready.connection);
}
export async function areaMatch(): Promise<string | null | undefined> {
  const { areas } = await sv.regions.areas({ gameKey: "g", for: "sessions" });
  const area: RegionArea | undefined = areas[0];
  const regions: string[] = area?.regions ?? [];
  void regions;
  // @ts-expect-error for is "sessions" or "pools"
  await sv.regions.areas({ for: "servers" });
  const session = await sv.sessions.create({ gameTypeConfigKey: "g", region: area?.id ?? "us-east", playerIps: ["198.51.100.23"] });
  return session.requestedArea;
}
export async function queueByArea(): Promise<string | null> {
  const { players } = await sv.regions.playerAreas(["198.51.100.23"], { areas: ["us-east"] });
  const one = await sv.regions.playerArea("198.51.100.23");
  const region: string | null | undefined = players[0]?.region ?? one.region;
  const vpn: boolean = one.vpn;
  void vpn;
  return region ?? null;
}
export function tlsServer(): () => void {
  const server = createServer(loadTls());
  return watchTls(server, { intervalMs: 30_000, onReload: (info: TlsReloadInfo) => void info.notAfter });
}
