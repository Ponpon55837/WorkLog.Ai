export * from "./backup-name.js";
export { boundedEditDistance } from "./edit-distance.js";
export { portFailureCode, type PortFailureCode } from "./port-failure.js";
export { commandName, STANDALONE_COMMAND_NAME } from "./command-name.js";

/**
 * How long an upgrade waits for the database's write lock before it gives up. It holds the lock through its backup, so
 * a process waiting for it outlasts the usual 5 seconds. The desktop recovery also reads it: an upgrade child still
 * queued for the lock when its App died gives up after this long (M-1).
 */
export const MIGRATION_LOCK_BUSY_TIMEOUT_MS = 30_000;

/**
 * The Node.js the desktop App bundles (Electron 45.5.0 also runs on it). Its SQLite (3.54.1) has the WAL-reset fix, and
 * its `node:sqlite` binds the `?NNN` parameters the code uses (from 24.7.0, nodejs/node#59350).
 */
export const MINIMUM_NODE_VERSION = "24.22.3";

/** The part of a `node:sqlite` connection the probe uses, so this package needs no `node:sqlite` import. */
export interface PositionalParameterProbeTarget {
  prepare(sql: string): { get(...values: number[]): unknown };
}

/**
 * Asks the running `node:sqlite` itself instead of inferring from the Node.js version, so a build that backports or
 * lacks the fix is judged by what it does. Older bindings throw `column index out of range` here.
 */
export function bindsPositionalParameters(db: PositionalParameterProbeTarget): boolean {
  try {
    return (db.prepare("SELECT ?2 AS second").get(1, 2) as { second?: unknown } | undefined)?.second === 2;
  } catch {
    return false;
  }
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function truncateText(value: string, maxLength = 240): string {
  return value.length <= maxLength ? value : `${value.slice(0, maxLength - 1)}…`;
}

export function truncateAtCodeUnitLimit(value: string, limit: number): { text: string; truncated: boolean } {
  if (value.length <= limit) return { text: value, truncated: false };
  if (limit <= 0) return { text: "", truncated: true };

  let prefixLength = limit - 1;
  const lastPrefixCodeUnit = value.charCodeAt(prefixLength - 1);
  const nextCodeUnit = value.charCodeAt(prefixLength);
  if (
    lastPrefixCodeUnit >= 0xd800 &&
    lastPrefixCodeUnit <= 0xdbff &&
    nextCodeUnit >= 0xdc00 &&
    nextCodeUnit <= 0xdfff
  ) {
    prefixLength -= 1;
  }
  return { text: `${value.slice(0, prefixLength)}…`, truncated: true };
}

/** Calendar dates use the host local time zone (the server runs on the user's machine); timestamps stay UTC ISO. */

export function localTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

export function serverClock(now: Date = new Date()): { serverTime: string; timeZone: string; utcOffset: string } {
  const offsetMinutes = -now.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? "+" : "-";
  const absolute = Math.abs(offsetMinutes);
  const utcOffset = `${sign}${String(Math.floor(absolute / 60)).padStart(2, "0")}:${String(absolute % 60).padStart(2, "0")}`;
  return { serverTime: now.toISOString(), timeZone: localTimeZone(), utcOffset };
}

export function toLocalCalendarDate(value: string | Date = new Date()): string {
  const date = typeof value === "string" ? new Date(value) : value;
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}
