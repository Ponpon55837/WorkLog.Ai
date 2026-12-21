import { createHash } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { createProjectPathResolver } from "@work-intelligence/project-policy";
import { nowIso } from "@work-intelligence/shared";
import {
  baseArguments,
  DEFAULT_TIMEOUT_MS,
  gitEnvironment,
  MAX_BUFFER_BYTES,
  runGitProcess,
  witnessed,
  type GitObservationDependencies,
  type GitRunnerOptions,
  type GitScope,
} from "./git-change-observation.js";
import { changedFileIdentity } from "./session-record-codecs.js";

export type BaselineFingerprintPath = {
  path: string;
  /** "absent", or the index entry as "<mode> <blob sha>". */
  index: string;
  /** "absent", or "<x|-><sha256 of the raw bytes>" where x marks the executable bit. */
  worktree: string;
};

export type BaselineFingerprint = {
  capturedAt: string;
  /** sha256 of the git dir and top level; the raw paths are never kept. */
  worktree: string;
  paths: BaselineFingerprintPath[];
};

export type BaselineFingerprintPlan = {
  scope: GitScope;
  paths: string[];
};

export const MAX_BASELINE_FINGERPRINT_PATHS = 200;
const MAX_FILE_BYTES = 8 * 1024 * 1024;
const MAX_TOTAL_BYTES = 64 * 1024 * 1024;
const GITLINK_MODE = "160000";

function hasUnsafePathCharacter(path: string): boolean {
  return path.includes("\n") || path.includes("\r") || path.includes("\0");
}

function sha256(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

/** Undefined means the path cannot be compared: unmerged stages or a submodule. */
function parseIndexEntries(output: string, wanted: Set<string>): Map<string, string | undefined> {
  const entries = new Map<string, string | undefined>();
  for (const record of output.split("\0")) {
    if (!record) continue;
    const tab = record.indexOf("\t");
    if (tab < 0) throw new Error("Malformed git ls-files output.");
    const [mode, sha, stage] = record.slice(0, tab).split(" ");
    const identity = changedFileIdentity(record.slice(tab + 1));
    if (!wanted.has(identity)) continue;
    entries.set(
      identity,
      stage === "0" && mode !== GITLINK_MODE && !entries.has(identity) ? `${mode} ${sha}` : undefined,
    );
  }
  return entries;
}

/** Only an absent path or a regular file within the caps can be compared; links and folders cannot. */
async function worktreeSlot(absolutePath: string, budget: { remaining: number }): Promise<string | undefined> {
  let stats;
  try {
    stats = await lstat(absolutePath);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? "absent" : undefined;
  }
  if (!stats.isFile() || stats.size > MAX_FILE_BYTES || stats.size > budget.remaining) return undefined;
  budget.remaining -= stats.size;
  const bytes = await readFile(absolutePath);
  if (bytes.length > MAX_FILE_BYTES) return undefined;
  return `${(stats.mode & 0o111) !== 0 ? "x" : "-"}:${sha256(bytes)}`;
}

/** Callers must only pass paths of a tracked project; any failure yields no fingerprint. */
export async function captureBaselineFingerprint(
  plan: BaselineFingerprintPlan,
  dependencies: GitObservationDependencies = {},
): Promise<BaselineFingerprint | undefined> {
  if (plan.paths.length === 0 || plan.paths.length > MAX_BASELINE_FINGERPRINT_PATHS) return undefined;
  try {
    const resolver = createProjectPathResolver(plan.scope.root);
    const candidates = new Map<string, { path: string; absolute: string }>();
    for (const path of plan.paths) {
      const absolute = hasUnsafePathCharacter(path) ? undefined : resolver.safePath(path);
      if (absolute) candidates.set(changedFileIdentity(path), { path, absolute });
    }
    if (candidates.size === 0) return undefined;

    const runGit = dependencies.runGit ?? runGitProcess;
    const options: GitRunnerOptions = {
      timeoutMs: dependencies.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      maxBuffer: MAX_BUFFER_BYTES,
      env: { ...gitEnvironment(), GIT_CEILING_DIRECTORIES: plan.scope.ceiling },
    };
    const prefix = baseArguments(plan.scope.root);
    const [location, indexOutput] = await Promise.all([
      runGit([...prefix, "rev-parse", "--absolute-git-dir", "--show-toplevel"], options),
      runGit(
        [...prefix, "ls-files", "-s", "-z", "--", ...[...candidates.values()].map((entry) => entry.path)],
        options,
      ),
    ]);
    const lines = location.split("\n").filter(Boolean);
    if (lines.length !== 2 || !witnessed(plan.scope, location)) return undefined;
    const indexEntries = parseIndexEntries(indexOutput, new Set(candidates.keys()));

    const budget = { remaining: MAX_TOTAL_BYTES };
    const paths: BaselineFingerprintPath[] = [];
    for (const [identity, { path, absolute }] of candidates) {
      const index = indexEntries.has(identity) ? indexEntries.get(identity) : "absent";
      const worktree = index === undefined ? undefined : await worktreeSlot(absolute, budget);
      if (index !== undefined && worktree !== undefined) paths.push({ path, index, worktree });
    }
    return paths.length > 0 ? { capturedAt: nowIso(), worktree: sha256(lines.join("\n")), paths } : undefined;
  } catch {
    return undefined;
  }
}
