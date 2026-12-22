import { createHash } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { createProjectPathResolver } from "@work-intelligence/project-policy";
import { nowIso } from "@work-intelligence/shared";
import { insidePath, type GitObservationDependencies } from "./git-change-observation.js";
import { pinnedGit, witnessGit, type ConfirmedScope } from "./git-witness.js";
import type { Stamped } from "./observation-stamp.js";
import { changedFileIdentity } from "./session-record-codecs.js";

export type BaselineFingerprintPath = {
  readonly path: string;
  /** "absent", or the index entry as "<mode> <blob sha>". */
  readonly index: string;
  /** "absent", or "<x|-><sha256 of the raw bytes>" where x marks the executable bit. */
  readonly worktree: string;
};

export type BaselineFingerprint = {
  readonly capturedAt: string;
  /** The identity of where it was read (`localIdentityOf`); the raw paths are never kept. */
  readonly worktree: string;
  readonly paths: readonly BaselineFingerprintPath[];
};

declare const capturedFingerprintBrand: unique symbol;

/** A fingerprint a witnessed read captured: only `captureBaselineFingerprint` makes one. */
export type CapturedFingerprint = BaselineFingerprint & Stamped & { readonly [capturedFingerprintBrand]: true };

export type BaselineFingerprintPlan = {
  scope: ConfirmedScope;
  /** ω: the base of the paths (`scope` says where Git reads). */
  root: string;
  /** local(q): what a fingerprint must share with another to be compared with it. */
  identity: string;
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
    const identity = changedFileIdentity(insidePath(record.slice(tab + 1)));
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
): Promise<CapturedFingerprint | undefined> {
  if (plan.paths.length === 0 || plan.paths.length > MAX_BASELINE_FINGERPRINT_PATHS) return undefined;
  try {
    const resolver = createProjectPathResolver(plan.root);
    const candidates = new Map<string, { path: string; absolute: string }>();
    for (const path of plan.paths) {
      const absolute = hasUnsafePathCharacter(path) ? undefined : resolver.safePath(path);
      if (absolute) candidates.set(changedFileIdentity(path), { path, absolute });
    }
    if (candidates.size === 0) return undefined;

    const limits = { timeoutMs: dependencies.timeoutMs };
    const witnessed = await witnessGit(plan.scope, limits);
    if (witnessed === undefined) return undefined;
    const indexOutput = await pinnedGit(
      witnessed,
      ["ls-files", "-s", "-z", "--", ...[...candidates.values()].map((entry) => entry.path)],
      limits,
    );
    const indexEntries = parseIndexEntries(indexOutput, new Set(candidates.keys()));

    const budget = { remaining: MAX_TOTAL_BYTES };
    const paths: BaselineFingerprintPath[] = [];
    for (const [identity, { path, absolute }] of candidates) {
      const index = indexEntries.has(identity) ? indexEntries.get(identity) : "absent";
      const worktree = index === undefined ? undefined : await worktreeSlot(absolute, budget);
      if (index !== undefined && worktree !== undefined) paths.push({ path, index, worktree });
    }
    if (paths.length === 0) return undefined;
    const { stamp } = plan.scope;
    const captured: BaselineFingerprint & Stamped = {
      capturedAt: nowIso(),
      worktree: plan.identity,
      paths,
      ...(stamp === undefined ? {} : { stamp }),
    };
    return captured as CapturedFingerprint;
  } catch {
    return undefined;
  }
}
