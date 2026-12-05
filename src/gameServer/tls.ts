/**
 * TLS for a game server that browsers connect to over `wss://` (secure WebSockets).
 *
 * For a game with **Browser players (secure WebSockets)** turned on, SplatterVault gets each server its own publicly
 * trusted certificate for its IP address and starts the game process with two variables:
 *
 * | Variable           | What it is                                                                              |
 * |--------------------|-----------------------------------------------------------------------------------------|
 * | `SV_TLS_CERT_FILE` | the certificate with its full chain (PEM), e.g. `/etc/sv-tls/current/cert.pem`           |
 * | `SV_TLS_KEY_FILE`  | its private key (PEM), readable by the game process only; it never leaves the server     |
 *
 * The game terminates TLS itself (nothing sits between the players and the game). The certificate is short-lived
 * (about 6 days) and SplatterVault renews it every few days while the server runs: the new files replace the old
 * ones at the same paths, atomically (a symbolic link is switched to a new folder). A long-running server must load
 * them again: {@link watchTls} does that without dropping a connection.
 *
 * Node.js only, no dependencies.
 */
import { X509Certificate } from "node:crypto";
import { readFileSync, statSync, type Stats } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { createSecureContext, type SecureContextOptions } from "node:tls";

import { intInRange, MAX_TIMER_MS } from "../core/validate.js";

/** The variable that holds the certificate file's path (full chain, PEM). */
export const TLS_CERT_FILE_ENV = "SV_TLS_CERT_FILE";
/** The variable that holds the private key file's path (PEM). */
export const TLS_KEY_FILE_ENV = "SV_TLS_KEY_FILE";

/** Why {@link loadTls} or {@link watchTls} failed. */
export type GameServerTlsErrorCode =
  /** `SV_TLS_CERT_FILE` or `SV_TLS_KEY_FILE` is not set: this server was started without a certificate. */
  | "tls_not_configured"
  /** A file could not be read (or changed while it was read). */
  | "tls_unreadable"
  /** The files do not hold a certificate and its matching private key. */
  | "tls_invalid";

/** A TLS certificate could not be loaded. */
export class GameServerTlsError extends Error {
  override readonly name = "GameServerTlsError";

  constructor(
    /** `tls_not_configured`, `tls_unreadable` or `tls_invalid`. */
    readonly code: GameServerTlsErrorCode,
    message: string,
    options?: { cause?: unknown }
  ) {
    super(message, options);
  }
}

type Env = Record<string, string | undefined>;

/** Where a server's certificate and key are. */
export interface TlsFiles {
  /** The certificate with its chain (PEM). */
  certFile: string;
  /** The private key (PEM). */
  keyFile: string;
}

/** Where to read the certificate from: the variables SplatterVault sets, or files of your own. */
export interface TlsFileOptions {
  /** The environment to read `SV_TLS_CERT_FILE` and `SV_TLS_KEY_FILE` from (default: `process.env`). */
  env?: Env;
  /** A certificate file to use instead of `SV_TLS_CERT_FILE` (e.g. a self-signed one for local development). */
  certFile?: string;
  /** A key file to use instead of `SV_TLS_KEY_FILE`. */
  keyFile?: string;
}

/** A certificate and its key, as `https.createServer()` and `tls.createServer()` take them. */
export interface TlsCredentials {
  cert: Buffer;
  key: Buffer;
}

const nonEmpty = (value: string | undefined): string | null => (value === undefined || value.trim() === "" ? null : value);

/**
 * The certificate and key files SplatterVault gave this game process (`SV_TLS_CERT_FILE`, `SV_TLS_KEY_FILE`), or null
 * when either is not set: the game has Browser players turned off, the certificate could not be issued in time (the
 * game then starts without one and players get no `wss://` URL), or the process runs outside SplatterVault. Use it to
 * choose between `wss://` and plain `ws://` (local development).
 */
export function tlsFiles(env: Env = process.env): TlsFiles | null {
  const certFile = nonEmpty(env[TLS_CERT_FILE_ENV]);
  const keyFile = nonEmpty(env[TLS_KEY_FILE_ENV]);
  return certFile !== null && keyFile !== null ? { certFile, keyFile } : null;
}

function resolveFiles(options: TlsFileOptions): TlsFiles {
  const env = options.env ?? process.env;
  const certFile = nonEmpty(options.certFile) ?? nonEmpty(env[TLS_CERT_FILE_ENV]);
  const keyFile = nonEmpty(options.keyFile) ?? nonEmpty(env[TLS_KEY_FILE_ENV]);
  if (certFile !== null && keyFile !== null) return { certFile, keyFile };
  const missing = [certFile === null ? TLS_CERT_FILE_ENV : null, keyFile === null ? TLS_KEY_FILE_ENV : null].filter(Boolean).join(" and ");
  throw new GameServerTlsError(
    "tls_not_configured",
    `${missing} ${missing.includes(" and ") ? "are" : "is"} not set: this server has no TLS certificate. SplatterVault sets ` +
      `${TLS_CERT_FILE_ENV} and ${TLS_KEY_FILE_ENV} for a game with Browser players (secure WebSockets) turned on, once ` +
      "the server's certificate is issued. Outside SplatterVault, pass { certFile, keyFile } (your own certificate) or " +
      "serve plain ws:// (check with tlsFiles() first)."
  );
}

const describeError = (err: unknown): string => (err instanceof Error ? err.message : String(err));

function readSync(path: string, what: string, envName: string): Buffer {
  try {
    return readFileSync(path);
  } catch (err) {
    throw new GameServerTlsError("tls_unreadable", `cannot read the TLS ${what} ${path} (${envName}): ${describeError(err)}`, { cause: err });
  }
}

/** Throws tls_invalid unless `cert` and `key` make a working secure context (a certificate and ITS key). */
function checkPair(credentials: TlsCredentials, files: TlsFiles, extra?: SecureContextOptions): void {
  try {
    createSecureContext({ ...extra, ...credentials });
  } catch (err) {
    throw new GameServerTlsError(
      "tls_invalid",
      `${files.certFile} and ${files.keyFile} are not a certificate and its private key: ${describeError(err)}`,
      { cause: err }
    );
  }
}

/**
 * Reads the server's certificate (full chain) and private key, for `https.createServer()` / `tls.createServer()`.
 * Synchronous: call it once at start-up. Throws a {@link GameServerTlsError}: `tls_not_configured` when
 * `SV_TLS_CERT_FILE` / `SV_TLS_KEY_FILE` are not set (see {@link tlsFiles}), `tls_unreadable` when a file cannot be
 * read, `tls_invalid` when they are not a certificate and its key.
 *
 * ```ts
 * import { createServer } from "node:https";
 * import { loadTls, watchTls } from "@splattervault/server/game-server";
 *
 * const server = createServer(loadTls());
 * const stopWatching = watchTls(server); // picks up each renewed certificate
 * ```
 */
export function loadTls(options: TlsFileOptions = {}): TlsCredentials {
  const files = resolveFiles(options);
  const read = (): TlsCredentials => ({
    cert: readSync(files.certFile, "certificate", TLS_CERT_FILE_ENV),
    key: readSync(files.keyFile, "private key", TLS_KEY_FILE_ENV)
  });
  const first = read();
  try {
    checkPair(first, files);
    return first;
  } catch {
    // The two reads may have met a renewal between them (the old certificate, the new key): read both once more.
    const second = read();
    checkPair(second, files);
    return second;
  }
}

/** What a server that {@link watchTls} reloads needs: `tls.Server` and `https.Server` have it. */
export interface TlsReloadable {
  setSecureContext(options: SecureContextOptions): void;
}

/** What {@link watchTls} loaded. */
export interface TlsReloadInfo extends TlsFiles {
  /** When the new certificate expires (its `notAfter`), or null if it could not be read. */
  notAfter: Date | null;
}

/** Options of {@link watchTls}. */
export interface WatchTlsOptions extends TlsFileOptions {
  /**
   * How often to look at the files, in ms: 100 to 2147483647 (default 60,000). Two `stat` calls each time; the files
   * are read only when they changed. A renewed certificate is installed days before the old one expires, so a minute
   * is plenty.
   */
  intervalMs?: number;
  /**
   * `server.setSecureContext()` replaces the server's whole secure context, not only the certificate: pass the TLS
   * options you created the server with (`ciphers`, `minVersion`, `ecdhCurve`, ...), other than `cert` and `key`, here.
   */
  secureContextOptions?: Omit<SecureContextOptions, "cert" | "key" | "pfx" | "passphrase">;
  /** Called after each reload (e.g. to log the new expiry). An exception it throws is ignored. */
  onReload?: (info: TlsReloadInfo) => void;
  /**
   * Called when a check fails (a file missing or unreadable for a moment, a half-written pair). The watcher never
   * throws: it keeps the certificate it has and tries again (after 1 s, then 2 s, 4 s, ... up to `intervalMs`). An
   * exception it throws is ignored.
   */
  onError?: (error: GameServerTlsError) => void;
}

/** What identifies a file's current content: a renewed file is a new file (new inode), or at least a new mtime. */
function fingerprint(s: Stats): string {
  return `${s.dev}:${s.ino}:${s.size}:${s.mtimeMs}:${s.ctimeMs}`;
}

function notAfterOf(cert: Buffer): Date | null {
  try {
    const x509 = new X509Certificate(cert) as X509Certificate & { validToDate?: Date };
    const date = x509.validToDate ?? new Date(x509.validTo);
    return Number.isNaN(date.getTime()) ? null : date;
  } catch {
    return null;
  }
}

const asTlsError = (err: unknown): GameServerTlsError =>
  err instanceof GameServerTlsError ? err : new GameServerTlsError("tls_unreadable", `TLS reload failed: ${describeError(err)}`, { cause: err });

/**
 * Keeps a running server on the current certificate: looks at `SV_TLS_CERT_FILE` and `SV_TLS_KEY_FILE` every
 * `intervalMs` (stat polling, which follows the symbolic link SplatterVault switches on renewal; `fs.watch` does not
 * see such a switch reliably) and, when they changed, reads both and calls `server.setSecureContext({ cert, key })`.
 * New connections get the new certificate; open ones are not touched.
 *
 * It never throws once started: a file that is missing or unreadable for a moment, or a pair read half-way through a
 * renewal, is reported to `onError` and tried again soon, and the server keeps the certificate it has. It throws only
 * at once, for a mistake: `tls_not_configured` (no files to watch), or a `server` without `setSecureContext`.
 *
 * Its timer does not keep the process alive. Returns a function that stops watching.
 *
 * ```ts
 * const server = https.createServer(loadTls());
 * const stop = watchTls(server, { onReload: ({ notAfter }) => console.log(`TLS certificate renewed, valid until ${notAfter?.toISOString()}`) });
 * // on shutdown: stop();
 * ```
 */
export function watchTls(server: TlsReloadable, options: WatchTlsOptions = {}): () => void {
  if (typeof server?.setSecureContext !== "function") {
    throw new TypeError("watchTls(server): server must be a tls.Server or https.Server (it has no setSecureContext)");
  }
  const files = resolveFiles(options);
  const intervalMs = intInRange(options.intervalMs ?? 60_000, "intervalMs", 100, MAX_TIMER_MS);
  const extra = options.secureContextOptions;

  const statSyncOrNull = (path: string): string | null => {
    try {
      return fingerprint(statSync(path));
    } catch {
      return null;
    }
  };
  // What the server was (most likely) created with: the files as they are now. Unknown (null) means "load next time".
  const startCert = statSyncOrNull(files.certFile);
  const startKey = statSyncOrNull(files.keyFile);
  let loaded: string | null = startCert !== null && startKey !== null ? `${startCert}|${startKey}` : null;

  let stopped = false;
  let failures = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const report = (err: unknown) => {
    try {
      options.onError?.(asTlsError(err));
    } catch {
      // the callback's own failure must not stop the watcher
    }
  };

  const current = async (): Promise<string> => {
    let certStat: Stats;
    let keyStat: Stats;
    try {
      [certStat, keyStat] = await Promise.all([stat(files.certFile), stat(files.keyFile)]);
    } catch (err) {
      throw new GameServerTlsError("tls_unreadable", `cannot read the TLS files ${files.certFile} / ${files.keyFile}: ${describeError(err)}`, {
        cause: err
      });
    }
    return `${fingerprint(certStat)}|${fingerprint(keyStat)}`;
  };

  const check = async (): Promise<void> => {
    const before = await current();
    if (before === loaded) return;
    let credentials: TlsCredentials;
    try {
      const [cert, key] = await Promise.all([readFile(files.certFile), readFile(files.keyFile)]);
      credentials = { cert, key };
    } catch (err) {
      throw new GameServerTlsError("tls_unreadable", `cannot read the TLS files ${files.certFile} / ${files.keyFile}: ${describeError(err)}`, {
        cause: err
      });
    }
    // A renewal between the reads would pair the old certificate with the new key: only a pair that did not change
    // while it was read, and that works, is installed.
    if ((await current()) !== before) throw new GameServerTlsError("tls_unreadable", "the TLS files changed while they were read; reading them again");
    checkPair(credentials, files, extra);
    if (stopped) return;
    server.setSecureContext({ ...extra, ...credentials });
    loaded = before;
    try {
      options.onReload?.({ ...files, notAfter: notAfterOf(credentials.cert) });
    } catch {
      // ignored, as documented
    }
  };

  const schedule = (ms: number) => {
    if (stopped) return;
    timer = setTimeout(tick, ms);
    timer.unref?.();
  };

  async function tick(): Promise<void> {
    if (stopped) return;
    let next = intervalMs;
    try {
      await check();
      failures = 0;
    } catch (err) {
      failures++;
      next = Math.min(intervalMs, 1000 * 2 ** Math.min(failures - 1, 20));
      if (!stopped) report(err);
    }
    schedule(next);
  }

  schedule(intervalMs);
  return () => {
    stopped = true;
    if (timer !== undefined) clearTimeout(timer);
  };
}
