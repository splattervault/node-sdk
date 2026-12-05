// A browser game's server-authoritative game server, run by SplatterVault, that players reach over wss://.
//
// For a game with "Browser players (secure WebSockets)" turned on, SplatterVault gives each server its own trusted
// certificate for its IP address and starts the game with SV_TLS_CERT_FILE / SV_TLS_KEY_FILE. The game terminates TLS
// itself (no proxy in between: the lowest latency), and watchTls swaps in each renewed certificate (every few days)
// without dropping a player. Outside SplatterVault (no certificate) it serves plain http / ws:// for local development.
//
// Launch arguments (game console → launch arguments): `--port {{slavePort}}` (the room port, which players are told
// as connection.primaryPort and connection.url) and, if your backend passes a match ticket that way,
// `--match-ticket <anything>` marked user-configurable (your backend overrides it per match).
//
//   npx tsx examples/browser-game-server.ts --port 8100 --match-ticket local-test
import { timingSafeEqual } from "node:crypto";
import { createServer as createHttpServer, type IncomingMessage, type Server as HttpServer, type ServerResponse } from "node:http";
import { createServer as createHttpsServer, type Server as HttpsServer } from "node:https";
import { pathToFileURL } from "node:url";

import { loadTls, readSessionEnvironment, tlsFiles, watchTls } from "@splattervault/server/game-server";

export interface GameServer {
  server: HttpServer | HttpsServer;
  /** true: https / wss:// (a SplatterVault certificate); false: plain http / ws:// (local development). */
  secure: boolean;
  port: number;
  close(): Promise<void>;
}

/** The value after `--name` in the launch arguments, or null. */
export function launchArg(argv: readonly string[], name: string): string | null {
  const i = argv.indexOf(name);
  return i >= 0 && i + 1 < argv.length ? (argv[i + 1] ?? null) : null;
}

/**
 * Whether a connecting player holds this match's ticket (`?ticket=...` on the wss:// URL your backend handed out).
 * The ticket is YOURS: your backend made it and passed it to this server (here as a launch argument). Players who
 * signed in to SplatterVault could send a player token instead (createPlayerTokenVerifier, main entry).
 */
export function admit(req: IncomingMessage, matchTicket: string | null): boolean {
  if (matchTicket === null) return true; // no ticket configured (local development)
  const given = new URL(req.url ?? "/", "http://game.invalid").searchParams.get("ticket") ?? "";
  const a = Buffer.from(given);
  const b = Buffer.from(matchTicket);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function startGameServer(options: { port: number; matchTicket?: string | null; env?: Record<string, string | undefined> }): Promise<GameServer> {
  const env = options.env ?? process.env;
  const session = readSessionEnvironment(env); // the session's code etc. (sessionId is null on a pool server)
  const matchTicket = options.matchTicket ?? null;

  const onRequest = (req: IncomingMessage, res: ServerResponse) => {
    // A health page; the game itself speaks WebSocket on the same port (see below).
    if (!admit(req, matchTicket)) {
      res.writeHead(403).end(); // nothing about the match for someone without its ticket
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ game: session.gameType, code: session.code }));
  };

  let server: HttpServer | HttpsServer;
  let stopWatching = () => {};
  const secure = tlsFiles(env) !== null;
  if (secure) {
    const https = createHttpsServer(loadTls({ env }), onRequest); // the certificate's full chain + its key
    stopWatching = watchTls(https, {
      env,
      onReload: ({ notAfter }) => console.log(`TLS certificate renewed; valid until ${notAfter?.toISOString() ?? "?"}`),
      // Transient (a renewal half-way, a file briefly unreadable): the server keeps its certificate and tries again.
      onError: (err) => console.warn(`TLS reload: ${err.code}: ${err.message}`)
    });
    server = https;
  } else {
    console.warn("no SV_TLS_CERT_FILE / SV_TLS_KEY_FILE: serving plain http / ws:// (local development)");
    server = createHttpServer(onRequest);
  }

  // The WebSocket endpoint, with the `ws` package (npm install ws; this example has no dependencies), on the SAME
  // server, so the same certificate (and its renewals) covers it:
  //
  //   import { WebSocketServer } from "ws";
  //   const wss = new WebSocketServer({ server });          // wss://<ip>:<port>, exactly connection.url
  //   wss.on("connection", (socket, req) => {
  //     if (!admit(req, matchTicket)) return socket.close(4401, "not in this match");
  //     socket.on("message", (data) => { /* your authoritative game loop */ });
  //   });
  //
  // Browsers connect with `new WebSocket(url + "?ticket=" + encodeURIComponent(ticket))`.

  await new Promise<void>((resolve) => server.listen(options.port, "0.0.0.0", resolve));
  const address = server.address();
  const port = address !== null && typeof address === "object" ? address.port : options.port;
  console.log(`${secure ? "wss" : "ws"}://…:${port} up (session code ${session.code ?? "none"})`);
  return {
    server,
    secure,
    port,
    close: () =>
      new Promise<void>((resolve) => {
        stopWatching();
        server.close(() => resolve());
      })
  };
}

// Run directly (not when imported).
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(launchArg(process.argv, "--port") ?? 8100);
  const game = await startGameServer({ port, matchTicket: launchArg(process.argv, "--match-ticket") });
  // When the match ends, exit: with "stop the session when the game process exits" (autoDestroyOnProcessExit) the
  // session ends with it; otherwise your backend stops it (sv.sessions.stop), or idleTimeoutMinutes / scheduledEndTime do.
  process.once("SIGTERM", () => void game.close().then(() => process.exit(0)));
}
