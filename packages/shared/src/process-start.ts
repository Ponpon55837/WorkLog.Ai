import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { windowsPowerShell } from "./windows-system-tool.js";

/**
 * How far two readings of one process's start may lie apart, in `ProcessStart` units: Linux tells the same number again,
 * elsewhere this process reads its own clock and the system tells another process's.
 */
const TOLERANCE = process.platform === "linux" ? 0 : 5;
const LOOKUP_TIMEOUT_MS = 5_000;

/**
 * When a process started, which with its id names one process: an id alone is given out again. Clock ticks since the boot
 * on Linux, seconds since 1970 elsewhere; neither moves when the clock is set.
 */
type ProcessStart = number;

/** The start of a process whose start the system, or an earlier version, did not tell. */
export const UNKNOWN_START: ProcessStart = 0;

/** Field 22 of `/proc/<pid>/stat`, counted from the last `)`: the program's name before it may hold spaces. */
function linuxStart(process: number | "self"): ProcessStart {
  const stat = readFileSync(`/proc/${process}/stat`, "utf8");
  return Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19]);
}

function commandStart(command: string, args: readonly string[]): ProcessStart {
  const output = execFileSync(command, args, {
    encoding: "utf8",
    timeout: LOOKUP_TIMEOUT_MS,
    windowsHide: true,
    stdio: ["ignore", "pipe", "ignore"],
    env: { ...process.env, LC_ALL: "C", TZ: "UTC" },
  });
  return Date.parse(`${output.trim()} UTC`) / 1000;
}

function readStart(processId: number): ProcessStart {
  if (process.platform === "linux") return linuxStart(processId);
  if (process.platform !== "win32") return commandStart("ps", ["-o", "lstart=", "-p", String(processId)]);
  const script = `(Get-Process -Id ${Math.trunc(processId)}).StartTime.ToUniversalTime().ToString('yyyy-MM-dd HH:mm:ss')`;
  return commandStart(windowsPowerShell(), ["-NoProfile", "-NonInteractive", "-Command", script]);
}

function readOwnStart(): ProcessStart {
  if (process.platform !== "linux") return Math.round(performance.timeOrigin / 1000);
  try {
    return linuxStart("self");
  } catch {
    return UNKNOWN_START;
  }
}

/** This process's start. */
export const OWN_PROCESS_START: ProcessStart = readOwnStart();

/**
 * Whether the process that has `processId` now started when `start` says: false only when the system tells another start.
 * It asks the system for a process other than this one, so it is for the rare case that an id found is in use.
 */
export function isProcessFrom(processId: number, start: ProcessStart): boolean {
  if (start === UNKNOWN_START) return true;
  let found: ProcessStart;
  try {
    found = processId === process.pid ? OWN_PROCESS_START : readStart(processId);
  } catch {
    return true;
  }
  return !Number.isFinite(found) || found === UNKNOWN_START || Math.abs(found - start) <= TOLERANCE;
}
