/**
 * `@splattervault/server/game-server`: for the game process SplatterVault runs on its servers. It holds no API client
 * and needs no API key (a game server should not hold your organization API key): what the session's environment
 * says, and the server's TLS certificate for browsers (`wss://`).
 *
 * ```ts
 * import { createServer } from "node:https";
 * import { loadTls, readSessionEnvironment, tlsFiles, watchTls } from "@splattervault/server/game-server";
 *
 * const server = createServer(loadTls()); // SV_TLS_CERT_FILE / SV_TLS_KEY_FILE
 * watchTls(server); // reloads each renewed certificate
 * ```
 *
 * Node.js only, no dependencies. Player-token verification is in the main entry (`@splattervault/server`), which needs
 * no API key either.
 *
 * @module game-server
 */
export { readSessionEnvironment, type SessionEnvironment } from "../sessionEnv.js";
export { MAX_REPORTED_PLAYERS, reportPlayerCount } from "../reportPlayerCount.js";
export {
  GameServerTlsError,
  loadTls,
  tlsFiles,
  TLS_CERT_FILE_ENV,
  TLS_KEY_FILE_ENV,
  watchTls,
  type GameServerTlsErrorCode,
  type TlsCredentials,
  type TlsFileOptions,
  type TlsFiles,
  type TlsReloadable,
  type TlsReloadInfo,
  type WatchTlsOptions
} from "./tls.js";
