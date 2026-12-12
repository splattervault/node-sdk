// reportPlayerCount: the always-on server's player count, written to SV_STATUS_FILE.
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { reportPlayerCount } from "../src/index.js";
import * as gameServer from "../src/gameServer/index.js";

let dir: string;
const saved = process.env.SV_STATUS_FILE;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "sv-status-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  if (saved === undefined) delete process.env.SV_STATUS_FILE;
  else process.env.SV_STATUS_FILE = saved;
});

describe("reportPlayerCount", () => {
  it("writes players and a time to SV_STATUS_FILE, leaving no temp file", () => {
    const file = join(dir, "status.json");
    process.env.SV_STATUS_FILE = file;
    reportPlayerCount(7);
    const body = JSON.parse(readFileSync(file, "utf8"));
    expect(body.players).toBe(7);
    expect(Number.isNaN(Date.parse(body.at))).toBe(false);
    reportPlayerCount(0);
    expect(JSON.parse(readFileSync(file, "utf8")).players).toBe(0);
    expect(readdirSync(dir)).toEqual(["status.json"]);
  });

  it("does nothing when SV_STATUS_FILE is not set", () => {
    delete process.env.SV_STATUS_FILE;
    expect(() => reportPlayerCount(3)).not.toThrow();
    expect(readdirSync(dir)).toEqual([]);
  });

  it("throws RangeError for anything but a whole number from 0 to 100000, even when unset", () => {
    delete process.env.SV_STATUS_FILE;
    for (const bad of [-1, 1.5, 100001, Number.NaN, Infinity, "3" as unknown as number]) {
      expect(() => reportPlayerCount(bad)).toThrow(RangeError);
    }
    expect(() => reportPlayerCount(100000)).not.toThrow();
  });

  it("swallows file system errors", () => {
    process.env.SV_STATUS_FILE = join(dir, "missing", "status.json");
    expect(() => reportPlayerCount(2)).not.toThrow();
    process.env.SV_STATUS_FILE = dir; // a directory: the rename fails
    expect(() => reportPlayerCount(2)).not.toThrow();
  });

  it("is also on the game-server entry", () => {
    expect(gameServer.reportPlayerCount).toBe(reportPlayerCount);
  });
});
