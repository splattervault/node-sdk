import { renameSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

/** The most players a report may carry. */
export const MAX_REPORTED_PLAYERS = 100000;

/**
 * Tell an always-on server how many players are in your game right now, so its page shows them.
 *
 * An always-on server sets `SV_STATUS_FILE`; this writes `{"players": n, "at": "<time>"}` there, as a new file renamed
 * over the old one so a reader never sees half a file. Without `SV_STATUS_FILE` (your own machine, a room server) it
 * does nothing. Call it whenever the count changes, and at least once a minute: a count older than 2 minutes is
 * ignored.
 *
 * It never throws because of the disk: a missing folder or a full disk is skipped, so reporting can never crash the
 * game.
 *
 * @param count a whole number from 0 to 100000
 * @throws RangeError when `count` is not a whole number from 0 to 100000
 */
export function reportPlayerCount(count: number): void {
  if (!Number.isInteger(count) || count < 0 || count > MAX_REPORTED_PLAYERS) {
    throw new RangeError(`count must be a whole number from 0 to ${MAX_REPORTED_PLAYERS}`);
  }
  const file = process.env.SV_STATUS_FILE;
  if (!file) return;
  const tmp = join(dirname(file), `.${basename(file)}.${process.pid}.tmp`);
  try {
    writeFileSync(tmp, JSON.stringify({ players: count, at: new Date().toISOString() }));
    renameSync(tmp, file);
  } catch {
    try {
      unlinkSync(tmp);
    } catch {
      /* nothing to clean up */
    }
  }
}
