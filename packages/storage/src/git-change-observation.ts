import type { ChangedFileChange } from "@work-intelligence/core";
import { pinnedGit, witnessGit, type ConfirmedScope, type ObservedCommit } from "./git-witness.js";
import { changedFileIdentity, isCommitSha } from "./session-record-codecs.js";

/*
 * The changed files of a confirmed checkout, read through the processes of `git-witness.ts` (the invariant, the
 * three-line witness, the pin and the cost are stated there). A read is up to four processes: the witness, which runs
 * first, then the base (`merge-base`), the tracked changes and the untracked files, each pinned to the repository the
 * witness reported; a batch whose witness fails runs nothing else, and nothing of it is a fact.
 */

export type GitObservationRequest = {
  scope: ConfirmedScope;
  paths: string[];
  /** Used only while it is still an ancestor of HEAD. */
  baseCommit?: ObservedCommit;
};

declare const observedChangesBrand: unique symbol;

/** The changed files a witnessed read gave: only `observeGitChangedFileChanges` makes one. */
export type GitObservedChanges = {
  readonly [observedChangesBrand]: true;
  readonly base: string;
  readonly changes: readonly ChangedFileChange[];
};

export type GitObservationDependencies = {
  timeoutMs?: number;
};

/** Matches the changedFileChanges schema maximum. */
const MAX_OBSERVED_PATHS = 200;

/** Throws on a truncated record so the caller drops the whole observation. */
function parseNameStatus(output: string, allowed: Set<string>): ChangedFileChange[] {
  const tokens = output.split("\0");
  if (tokens[tokens.length - 1] === "") tokens.pop();
  const changes: ChangedFileChange[] = [];
  let index = 0;
  const next = (): string => {
    const token = tokens[index++];
    if (token === undefined || token === "") throw new Error("Malformed git name-status output.");
    return token;
  };
  while (index < tokens.length) {
    const code = next()[0];
    if (code === "R" || code === "C") {
      const from = next();
      const to = next();
      if (!allowed.has(changedFileIdentity(to))) continue;
      changes.push(code === "R" ? { path: to, status: "renamed", previousPath: from } : { path: to, status: "added" });
      continue;
    }
    const path = next();
    const status =
      code === "A" ? "added" : code === "M" || code === "T" ? "modified" : code === "D" ? "deleted" : undefined;
    if (status && allowed.has(changedFileIdentity(path))) changes.push({ path, status });
  }
  return changes;
}

function parseNulList(output: string): string[] {
  return output.split("\0").filter(Boolean);
}

/** Callers must only pass paths of a project that policy already allows; a `ConfirmedScope` is a confirmed checkout. */
export async function observeGitChangedFileChanges(
  request: GitObservationRequest,
  dependencies: GitObservationDependencies = {},
): Promise<GitObservedChanges | undefined> {
  const limits = { timeoutMs: dependencies.timeoutMs };
  const paths = [...new Set(request.paths)].slice(0, MAX_OBSERVED_PATHS);
  if (paths.length === 0) return undefined;
  const allowed = new Set(paths.map(changedFileIdentity));

  try {
    const witnessed = await witnessGit(request.scope, limits);
    if (witnessed === undefined) return undefined;
    let base = "HEAD";
    if (request.baseCommit && isCommitSha(request.baseCommit)) {
      try {
        await pinnedGit(witnessed, ["merge-base", "--is-ancestor", request.baseCommit, "HEAD"], limits);
        base = request.baseCommit.toLowerCase();
      } catch {
        base = "HEAD";
      }
    }
    // Both are awaited even when one fails, so no git process is left running in the project.
    const [trackedResult, untrackedResult] = await Promise.allSettled([
      pinnedGit(
        witnessed,
        ["diff", "--no-ext-diff", "--no-color", "--relative", "-M", "--name-status", "-z", base, "--", ...paths],
        limits,
      ),
      pinnedGit(witnessed, ["ls-files", "--others", "--exclude-standard", "-z", "--", ...paths], limits),
    ]);
    if (trackedResult.status === "rejected" || untrackedResult.status === "rejected") return undefined;
    const tracked = trackedResult.value;
    const untracked = untrackedResult.value;
    const changes = parseNameStatus(tracked, allowed);
    const seen = new Set(changes.map((change) => changedFileIdentity(change.path)));
    for (const path of parseNulList(untracked)) {
      const identity = changedFileIdentity(path);
      if (allowed.has(identity) && !seen.has(identity)) {
        seen.add(identity);
        changes.push({ path, status: "added" });
      }
    }
    const observed: Pick<GitObservedChanges, "base" | "changes"> = { base, changes };
    return observed as GitObservedChanges;
  } catch {
    return undefined;
  }
}
