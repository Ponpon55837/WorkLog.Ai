import { readdirSync, readFileSync } from "node:fs";
import { betweenPolls } from "./waits.js";

function read(pid: string, name: string): string {
  try {
    return readFileSync(`/proc/${pid}/${name}`, "utf8");
  } catch {
    // Gone since it was listed, or another user's.
    return "";
  }
}

/** The state and the parent follow the command name, which may hold any character; a zombie has ended. */
function isChild(pid: string): boolean {
  const stat = read(pid, "stat");
  const [state, parent] = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
  return state !== "Z" && Number(parent) === process.pid;
}

function startedHere(folder: string): string[] {
  return readdirSync("/proc")
    .filter((name) => /^\d+$/.test(name) && Number(name) !== process.pid)
    .filter((pid) => isChild(pid) || read(pid, "environ").includes(folder))
    .map((pid) => `${pid} ${read(pid, "cmdline").replaceAll("\0", " ").trim().slice(0, 300)}`);
}

/**
 * The processes this one started that still run after `limit` ms: its own children, and those whose environment names
 * `folder`, which a grandchild keeps after its parent is gone. One that was told to stop gets that time. Linux only.
 */
export async function processesLeft(folder: string, limit = 5_000): Promise<string[]> {
  const end = performance.now() + limit;
  let left = startedHere(folder);
  while (left.length > 0 && performance.now() < end) {
    await betweenPolls(20);
    left = startedHere(folder);
  }
  return left;
}
