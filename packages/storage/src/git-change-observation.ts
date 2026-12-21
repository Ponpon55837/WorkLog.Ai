import type { ChangedFileChange } from "@work-intelligence/core";
import {
  baseArguments,
  DEFAULT_TIMEOUT_MS,
  MAX_BUFFER_BYTES,
  runGitProcess,
  scopeEnvironment,
  witnessedRest,
  WITNESS_ARGUMENTS,
  type ConfirmedScope,
  type GitRunner,
  type GitRunnerOptions,
} from "./git-witness.js";
import { changedFileIdentity, isCommitSha } from "./session-record-codecs.js";

/*
 * The changed files of a confirmed checkout, read through the witnessed processes of `git-witness.ts` (the invariant,
 * the three-line witness and the cost are stated there). A read is up to four processes: the base (`merge-base`), the
 * tracked changes, the untracked files, and a `rev-parse` of the witness that runs beside them; a batch whose witness
 * fails is dropped whole, and nothing of it is a fact.
 */

export type GitObservationRequest = {
  scope: ConfirmedScope;
  paths: string[];
  /** Used only while it is still an ancestor of HEAD. */
  baseCommit?: string;
};

export type GitObservedChanges = {
  base: string;
  changes: ChangedFileChange[];
};

export type GitObservationDependencies = {
  runGit?: GitRunner;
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
  const runGit = dependencies.runGit ?? runGitProcess;
  const options: GitRunnerOptions = {
    timeoutMs: dependencies.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    maxBuffer: MAX_BUFFER_BYTES,
    env: scopeEnvironment(request.scope),
  };
  const paths = [...new Set(request.paths)].slice(0, MAX_OBSERVED_PATHS);
  if (paths.length === 0) return undefined;
  const allowed = new Set(paths.map(changedFileIdentity));
  const prefix = baseArguments(request.scope.root);

  try {
    let base = "HEAD";
    if (request.baseCommit && isCommitSha(request.baseCommit)) {
      try {
        await runGit([...prefix, "merge-base", "--is-ancestor", request.baseCommit, "HEAD"], options);
        base = request.baseCommit.toLowerCase();
      } catch {
        base = "HEAD";
      }
    }
    // Both are awaited even when one fails, so no git process is left running in the project.
    const [trackedResult, untrackedResult, witnessResult] = await Promise.allSettled([
      runGit(
        [
          ...prefix,
          "diff",
          "--no-ext-diff",
          "--no-color",
          "--relative",
          "-M",
          "--name-status",
          "-z",
          base,
          "--",
          ...paths,
        ],
        options,
      ),
      runGit([...prefix, "ls-files", "--others", "--exclude-standard", "-z", "--", ...paths], options),
      runGit([...prefix, "rev-parse", ...WITNESS_ARGUMENTS], options),
    ]);
    if (
      trackedResult.status === "rejected" ||
      untrackedResult.status === "rejected" ||
      witnessResult.status === "rejected" ||
      witnessedRest(request.scope, witnessResult.value) === undefined
    ) {
      return undefined;
    }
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
    return { base, changes };
  } catch {
    return undefined;
  }
}
