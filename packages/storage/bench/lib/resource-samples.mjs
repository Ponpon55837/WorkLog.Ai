import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, readlinkSync, statfsSync, statSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";

/** @typedef {{ database: number, wal: number, temporary: number, backups: number }} FileBytes */
/** @typedef {{ atMs: number, stage: string, files: FileBytes, memory: Record<string, number>, freeDisk: number, freeMemory: number }} ResourceSample */
/** @typedef {{ tier: string, stage: string, resource: string, free: number, needed: number }} Shortage */

/** @param {() => number} read a file or a process that is gone meanwhile counts 0 */
function orZero(read) {
  try {
    return read();
  } catch {
    return 0;
  }
}

/** @param {string} directory @param {(name: string) => boolean} [holds] */
function bytesIn(directory, holds = () => true) {
  /** @type {string[]} */
  let names = [];
  orZero(() => (names = readdirSync(directory, { recursive: true, encoding: "utf8" })).length);
  const sizeOf = (/** @type {string} */ name) => {
    const entry = statSync(join(directory, name));
    return entry.isFile() ? entry.size : 0;
  };
  return names.filter(holds).reduce((sum, name) => sum + orZero(() => sizeOf(name)), 0);
}

/**
 * SQLite removes a temporary file's name as soon as it has opened it (https://sqlite.org/tempfiles.html), so on Linux
 * its size is read through the process that holds it; elsewhere only the files with a name are seen.
 * @param {string} directory @param {number} pid
 */
function unnamedBytes(directory, pid) {
  const descriptors = `/proc/${pid}/fd`;
  /** @type {string[]} */
  let names = [];
  orZero(() => (names = readdirSync(descriptors)).length);
  return names.reduce((sum, name) => {
    const path = join(descriptors, name);
    return (
      sum +
      orZero(() => {
        const target = readlinkSync(path);
        return target.startsWith(directory) && target.endsWith(" (deleted)") ? statSync(path).size : 0;
      })
    );
  }, 0);
}

/** The memory a process holds (resident set), in bytes; 0 on Windows, which neither way can tell. @param {number} pid */
function residentBytes(pid) {
  if (process.platform === "linux")
    return orZero(() => Number(/^VmRSS:\s+(\d+) kB$/m.exec(readFileSync(`/proc/${pid}/status`, "utf8"))?.[1]) * 1024);
  if (process.platform === "win32") return 0;
  return orZero(() => Number(execFileSync("ps", ["-o", "rss=", "-p", String(pid)], { encoding: "utf8" })) * 1024);
}

/**
 * One look at the workspace (`data/`, `data/backups/`, `temporary/`) and at the processes, by role.
 * @param {{ workspace: string, stage: string, atMs: number, pids: Record<string, number> }} options
 * @returns {ResourceSample}
 */
export function sampleResources({ workspace, stage, atMs, pids }) {
  const data = join(workspace, "data");
  const temporary = join(workspace, "temporary");
  const inBackups = (/** @type {string} */ name) => name.startsWith("backups");
  const disk = statfsSync(workspace);
  const held = Object.values(pids).reduce((sum, pid) => sum + unnamedBytes(temporary, pid), 0);
  return {
    atMs,
    stage,
    files: {
      database: bytesIn(data, (name) => !inBackups(name) && name.endsWith(".sqlite")),
      wal: bytesIn(data, (name) => !inBackups(name) && name.endsWith(".sqlite-wal")),
      temporary: bytesIn(temporary) + held,
      backups: bytesIn(data, inBackups),
    },
    memory: Object.fromEntries(Object.entries(pids).map(([role, pid]) => [role, residentBytes(pid)])),
    freeDisk: disk.bavail * disk.bsize,
    freeMemory: process.availableMemory(),
  };
}

/**
 * The largest of each size and of each process's memory, with the moment and the stage it was seen in.
 * @param {ResourceSample[]} samples
 */
export function peaksOf(samples) {
  /** @type {Record<string, { bytes: number, atMs: number, stage: string }>} */
  const peaks = {};
  for (const { atMs, stage, files, memory } of samples) {
    const all = Object.values(memory).reduce((sum, bytes) => sum + bytes, 0);
    const memories = Object.entries({ ...memory, "all processes": all }).map(([role, bytes]) => [
      `memory: ${role}`,
      bytes,
    ]);
    for (const [name, bytes] of [...Object.entries(files), ...memories])
      if (!(Number(bytes) <= (peaks[name]?.bytes ?? -1))) peaks[name] = { bytes: Number(bytes), atMs, stage };
  }
  return peaks;
}

/**
 * What is about to run out: less free than the reserve and what the stage is going to write.
 *
 *   short <=> free(r) < reserve(r) + need(r)
 * @param {ResourceSample} sample
 * @param {{ tier: string, reserveDisk: number, reserveMemory: number, needDisk?: number }} limits
 * @returns {Shortage | undefined}
 */
export function shortageOf({ stage, freeDisk, freeMemory }, { tier, reserveDisk, reserveMemory, needDisk = 0 }) {
  const wanted = [
    { resource: "disk", free: freeDisk, needed: reserveDisk + needDisk },
    { resource: "memory", free: freeMemory, needed: reserveMemory },
  ];
  const short = wanted.find(({ free, needed }) => free < needed);
  return short && { tier, stage, ...short };
}
