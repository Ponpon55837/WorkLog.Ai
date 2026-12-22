import { readEnginesNode } from "../../../plugins/work-intelligence/scripts/node-range.mjs";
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
 * The supported Node.js range, read from the package.json three levels above this file: the root package.json in a
 * checkout, and the one the builds write beside a bundle (with `engines.node` copied from the root). It is written in one
 * place, the root `engines.node`. Empty when unreadable, which unsupportedNodeMessage refuses for every version. The entry points check the same
 * value in their shells (plugins/work-intelligence/scripts/node-range.mjs) before this module loads.
 */
export const SUPPORTED_NODE_RANGE: string = readEnginesNode(new URL("../../../package.json", import.meta.url)) ?? "";

/**
 * The lower bound of the oldest supported line in SUPPORTED_NODE_RANGE, for the store's check at database open. The range
 * starts with it (`>=X.Y.Z`); empty when unreadable, which that check throws on.
 */
export const MINIMUM_NODE_VERSION: string = /^>=\s*(\d+\.\d+\.\d+)/.exec(SUPPORTED_NODE_RANGE)?.[1] ?? "";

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
