// 0.2.0: @splattervault/server/game-server: loadTls / watchTls for a game server browsers reach over wss://.
// The wrapper writes each certificate generation to its own folder and switches a symbolic link (`current`) to it;
// these tests do exactly that, against a real https server on 127.0.0.1.
import { X509Certificate } from "node:crypto";
import { mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { type IncomingMessage, request as httpRequest } from "node:http";
import { createServer, request as httpsRequest, type Server } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect, type SecureContextOptions } from "node:tls";

import { afterEach, describe, expect, it } from "vitest";

import { launchArg, startGameServer } from "../examples/browser-game-server.js";
import * as gameServer from "../src/gameServer/index.js";
import { GameServerTlsError, loadTls, tlsFiles, watchTls, type TlsReloadInfo } from "../src/gameServer/index.js";
import { CERT_A, CERT_B, KEY_A, KEY_B } from "./helpers/tlsFixtures.js";

const FP_A = new X509Certificate(CERT_A).fingerprint256;
const FP_B = new X509Certificate(CERT_B).fingerprint256;

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

/** /tmp/x/sv-tls with gen-1 (cert A) and `current` → gen-1, as the wrapper lays it out. */
function tlsDir(): { root: string; env: Record<string, string>; writeGen(n: number, cert: string, key: string): void; switchTo(n: number): void } {
  const root = mkdtempSync(join(tmpdir(), "sv-tls-test-"));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const writeGen = (n: number, cert: string, key: string) => {
    mkdirSync(join(root, `gen-${n}`), { recursive: true });
    writeFileSync(join(root, `gen-${n}`, "cert.pem"), cert);
    writeFileSync(join(root, `gen-${n}`, "key.pem"), key);
  };
  // Atomic switch: a new link beside the old one, renamed over it.
  const switchTo = (n: number) => {
    const next = join(root, `current.next-${n}-${Date.now()}`);
    symlinkSync(`gen-${n}`, next);
    renameSync(next, join(root, "current"));
  };
  writeGen(1, CERT_A, KEY_A);
  switchTo(1);
  return {
    root,
    env: { SV_TLS_CERT_FILE: join(root, "current", "cert.pem"), SV_TLS_KEY_FILE: join(root, "current", "key.pem") },
    writeGen,
    switchTo
  };
}

async function listen(server: Server): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no port");
  return address.port;
}

/** The SHA-256 fingerprint of the certificate a new TLS connection to the server is given. */
function servedFingerprint(port: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = connect({ host: "127.0.0.1", port, rejectUnauthorized: false }, () => {
      const fp = socket.getPeerCertificate().fingerprint256;
      socket.end();
      resolve(fp);
    });
    socket.on("error", reject);
  });
}

async function waitFor(condition: () => boolean | Promise<boolean>, timeoutMs = 5000): Promise<void> {
  const until = Date.now() + timeoutMs;
  while (!(await condition())) {
    if (Date.now() > until) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 25));
  }
}

describe("tlsFiles", () => {
  it("answers both paths, or null when either variable is missing or empty", () => {
    expect(tlsFiles({ SV_TLS_CERT_FILE: "/etc/sv-tls/current/cert.pem", SV_TLS_KEY_FILE: "/etc/sv-tls/current/key.pem" })).toEqual({
      certFile: "/etc/sv-tls/current/cert.pem",
      keyFile: "/etc/sv-tls/current/key.pem"
    });
    expect(tlsFiles({})).toBeNull();
    expect(tlsFiles({ SV_TLS_CERT_FILE: "/c.pem" })).toBeNull();
    expect(tlsFiles({ SV_TLS_CERT_FILE: "/c.pem", SV_TLS_KEY_FILE: " " })).toBeNull();
    expect(tlsFiles()).toEqual(tlsFiles(process.env));
  });
});

describe("loadTls", () => {
  it("reads the certificate and key the variables point at (through the symbolic link)", () => {
    const { env } = tlsDir();
    const creds = loadTls({ env });
    expect(Object.keys(creds).sort()).toEqual(["cert", "key"]);
    expect(creds.cert.toString()).toBe(CERT_A);
    expect(creds.key.toString()).toBe(KEY_A);
  });

  it("takes files of your own instead (local development)", () => {
    const { root } = tlsDir();
    const creds = loadTls({ env: {}, certFile: join(root, "gen-1", "cert.pem"), keyFile: join(root, "gen-1", "key.pem") });
    expect(creds.cert.toString()).toBe(CERT_A);
  });

  it("tls_not_configured names what is missing and says what to do", () => {
    const both = (() => {
      try {
        loadTls({ env: {} });
      } catch (err) {
        return err;
      }
    })();
    expect(both).toBeInstanceOf(GameServerTlsError);
    expect(both).toMatchObject({ code: "tls_not_configured", name: "GameServerTlsError" });
    expect((both as Error).message).toMatch(/^SV_TLS_CERT_FILE and SV_TLS_KEY_FILE are not set/);
    expect((both as Error).message).toMatch(/Browser players/);
    expect(() => loadTls({ env: { SV_TLS_CERT_FILE: "/c.pem" } })).toThrow(/^SV_TLS_KEY_FILE is not set/);
  });

  it("tls_unreadable for a missing file, tls_invalid for a certificate with another key", () => {
    const { root, env, writeGen } = tlsDir();
    expect(() => loadTls({ env: { ...env, SV_TLS_KEY_FILE: join(root, "nope.pem") } })).toThrow(
      expect.objectContaining({ code: "tls_unreadable", message: expect.stringContaining("SV_TLS_KEY_FILE") })
    );
    writeGen(2, CERT_A, KEY_B);
    expect(() => loadTls({ env, certFile: join(root, "gen-2", "cert.pem"), keyFile: join(root, "gen-2", "key.pem") })).toThrow(
      expect.objectContaining({ code: "tls_invalid" })
    );
  });

  it("serves an https server", async () => {
    const { env } = tlsDir();
    const port = await listen(createServer(loadTls({ env })));
    expect(await servedFingerprint(port)).toBe(FP_A);
  });
});

describe("watchTls", () => {
  it("installs the renewed certificate when the link is switched, without a restart", async () => {
    const dir = tlsDir();
    const server = createServer(loadTls({ env: dir.env }));
    const port = await listen(server);
    const reloads: TlsReloadInfo[] = [];
    const stop = watchTls(server, { env: dir.env, intervalMs: 100, onReload: (info) => reloads.push(info) });
    cleanups.push(stop);

    // Nothing changed: nothing is reloaded.
    await new Promise((r) => setTimeout(r, 350));
    expect(reloads).toEqual([]);
    expect(await servedFingerprint(port)).toBe(FP_A);

    dir.writeGen(2, CERT_B, KEY_B);
    dir.switchTo(2);
    await waitFor(() => reloads.length === 1);
    expect(reloads[0]).toMatchObject({ certFile: dir.env.SV_TLS_CERT_FILE, keyFile: dir.env.SV_TLS_KEY_FILE });
    expect(reloads[0]!.notAfter?.getUTCFullYear()).toBe(2126);
    expect(await servedFingerprint(port)).toBe(FP_B);

    // And at the next renewal.
    dir.writeGen(3, CERT_A, KEY_A);
    dir.switchTo(3);
    await waitFor(() => reloads.length === 2);
    expect(await servedFingerprint(port)).toBe(FP_A);
  });

  it("never throws on a transient failure: reports it, keeps the certificate it has, and recovers", async () => {
    const dir = tlsDir();
    const server = createServer(loadTls({ env: dir.env }));
    const port = await listen(server);
    const errors: GameServerTlsError[] = [];
    let reloads = 0;
    cleanups.push(
      watchTls(server, {
        env: dir.env,
        intervalMs: 100,
        onError: (e) => {
          errors.push(e);
          throw new Error("a failing onError is ignored");
        },
        onReload: () => {
          reloads++;
          throw new Error("a failing onReload is ignored");
        }
      })
    );

    // The link points at a folder that is not there (yet).
    dir.switchTo(9);
    await waitFor(() => errors.length >= 1);
    expect(errors[0]).toBeInstanceOf(GameServerTlsError);
    expect(errors[0]!.code).toBe("tls_unreadable");
    expect(await servedFingerprint(port)).toBe(FP_A);

    // A half-written generation: the new certificate with the old key.
    dir.writeGen(9, CERT_B, KEY_A);
    await waitFor(() => errors.some((e) => e.code === "tls_invalid"));
    expect(reloads).toBe(0);
    expect(await servedFingerprint(port)).toBe(FP_A);

    // Then the right key: installed.
    writeFileSync(join(dir.root, "gen-9", "key.pem"), KEY_B);
    await waitFor(() => reloads === 1);
    expect(await servedFingerprint(port)).toBe(FP_B);
  });

  it("stop() stops watching", async () => {
    const dir = tlsDir();
    const server = createServer(loadTls({ env: dir.env }));
    const port = await listen(server);
    let reloads = 0;
    const stop = watchTls(server, { env: dir.env, intervalMs: 100, onReload: () => reloads++ });
    stop();
    stop(); // twice is fine
    dir.writeGen(2, CERT_B, KEY_B);
    dir.switchTo(2);
    await new Promise((r) => setTimeout(r, 400));
    expect(reloads).toBe(0);
    expect(await servedFingerprint(port)).toBe(FP_A);
  });

  it("passes the server's other TLS options along with each new certificate", async () => {
    const dir = tlsDir();
    const seen: SecureContextOptions[] = [];
    const fake = { setSecureContext: (options: SecureContextOptions) => void seen.push(options) };
    cleanups.push(watchTls(fake, { env: dir.env, intervalMs: 100, secureContextOptions: { minVersion: "TLSv1.3" } }));
    dir.writeGen(2, CERT_B, KEY_B);
    dir.switchTo(2);
    await waitFor(() => seen.length === 1);
    expect(seen[0]).toMatchObject({ minVersion: "TLSv1.3" });
    expect(String(seen[0]!.cert)).toBe(CERT_B);
    expect(String(seen[0]!.key)).toBe(KEY_B);
  });

  it("throws at once only for a mistake: no files, no server, a bad interval", () => {
    const dir = tlsDir();
    const fake = { setSecureContext: () => undefined };
    expect(() => watchTls(fake, { env: {} })).toThrow(expect.objectContaining({ code: "tls_not_configured" }));
    expect(() => watchTls({} as never, { env: dir.env })).toThrow(TypeError);
    expect(() => watchTls(fake, { env: dir.env, intervalMs: 10 })).toThrow(RangeError);
    expect(() => watchTls(fake, { env: dir.env, intervalMs: Number.NaN })).toThrow(RangeError);
  });
});

describe("the game-server entry", () => {
  it("exports the session environment and TLS helpers, and no API client", () => {
    expect(Object.keys(gameServer).sort()).toEqual([
      "GameServerTlsError",
      "MAX_REPORTED_PLAYERS",
      "TLS_CERT_FILE_ENV",
      "TLS_KEY_FILE_ENV",
      "loadTls",
      "readSessionEnvironment",
      "reportPlayerCount",
      "tlsFiles",
      "watchTls"
    ]);
    expect(gameServer.TLS_CERT_FILE_ENV).toBe("SV_TLS_CERT_FILE");
    expect(gameServer.TLS_KEY_FILE_ENV).toBe("SV_TLS_KEY_FILE");
  });
});

describe("examples/browser-game-server.ts", () => {
  /** GET path on the example server (https with any certificate, or http): its status and body. */
  function fetchPage(secure: boolean, port: number, path: string): Promise<{ status: number; body: string }> {
    return new Promise((resolve, reject) => {
      const done = (res: IncomingMessage) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => (body += chunk));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
        res.on("error", reject);
      };
      const req = secure
        ? httpsRequest({ host: "127.0.0.1", port, path, rejectUnauthorized: false }, done)
        : httpRequest({ host: "127.0.0.1", port, path }, done);
      req.on("error", reject);
      req.end();
    });
  }
  const get = async (secure: boolean, port: number, path: string): Promise<number> => (await fetchPage(secure, port, path)).status;

  it("serves https with the SplatterVault certificate and admits only the match ticket", async () => {
    const dir = tlsDir();
    const game = await startGameServer({ port: 0, matchTicket: "t-123", env: { ...dir.env, CODE: "ABCD", GAME_TYPE: "PAINT" } });
    cleanups.push(() => game.close());
    expect(game.secure).toBe(true);
    expect(await servedFingerprint(game.port)).toBe(FP_A);
    expect(await get(true, game.port, "/?ticket=t-123")).toBe(200);
    expect(await get(true, game.port, "/?ticket=t-12")).toBe(403);
    expect(await get(true, game.port, "/")).toBe(403);
  });

  it("answers a 403 with an empty body: nothing about the match without its ticket", async () => {
    const dir = tlsDir();
    const game = await startGameServer({ port: 0, matchTicket: "t-123", env: { ...dir.env, CODE: "ABCD", GAME_TYPE: "PAINT" } });
    cleanups.push(() => game.close());
    expect(await fetchPage(true, game.port, "/?ticket=wrong")).toEqual({ status: 403, body: "" });
    const admitted = await fetchPage(true, game.port, "/?ticket=t-123");
    expect(admitted.status).toBe(200);
    expect(JSON.parse(admitted.body)).toEqual({ game: "PAINT", code: "ABCD" });
  });

  it("serves plain http without a certificate (local development)", async () => {
    const game = await startGameServer({ port: 0, env: {} });
    cleanups.push(() => game.close());
    expect(game.secure).toBe(false);
    expect(await get(false, game.port, "/")).toBe(200);
  });

  it("reads its launch arguments", () => {
    expect(launchArg(["node", "x", "--port", "8100", "--match-ticket", "abc"], "--port")).toBe("8100");
    expect(launchArg(["node", "x", "--port"], "--port")).toBeNull();
    expect(launchArg([], "--match-ticket")).toBeNull();
  });
});
