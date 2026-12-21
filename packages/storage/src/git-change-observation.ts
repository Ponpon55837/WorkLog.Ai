import { execFile, execFileSync } from "node:child_process";
import { dirname } from "node:path";
import type { ChangedFileChange } from "@work-intelligence/core";
import { real, type CheckoutLocation } from "./checkout-location.js";
import { changedFileIdentity, isCommitSha } from "./session-record-codecs.js";

/*
 * Every Git process of an observation runs inside a GitScope, and a GitScope is made only from a located checkout.
 *
 *   scope(ω)      = ⊥ when kind(ω) = ⊥, else (root, real(D(ω)), real(ω))
 *   usable(P, ω)  ⟺ real(first line of P's `rev-parse --absolute-git-dir`) = D(ω)       the witness
 *
 * `locate` reads the repository from files; Git discovers one again from the folder it is started in, and the two can
 * differ (an invalid `.git` folder inside another repository, a link, a path with a colon). The witness asks Git which
 * git dir it used and takes the batch only when it is the one `locate` named; a batch that fails it is dropped whole.
 * GIT_CEILING_DIRECTORIES (the folder above ω) keeps Git from running in anything above ω at all; it is a list split at
 * the path separator, so a path that holds one defeats it, which is why the witness, not the ceiling, is the invariant.
 * Cost: no process is added to the HEAD, prefix and fingerprint reads (the witness is the first line of what they
 * already print); the changed-file read has one more parallel `rev-parse`.
 */
declare const gitScopeBrand: unique symbol;

export interface GitScope {
  readonly [gitScopeBrand]: true;
  /** ω: the folder git is started in (`-C`). */
  readonly root: string;
  /** real(D(ω)): the git dir `locate` named, which every batch's witness must equal. */
  readonly gitDir: string;
  /** The length of an object id in the repository, when its config said. */
  readonly objectIdLength: 40 | 64 | undefined;
  /** real(ω)'s parent: git does not look in it, or above it. */
  readonly ceiling: string;
}

/** The scope of a located checkout, or undefined for a folder that is not one: the only way to make one. */
export function gitScope(location: CheckoutLocation): GitScope | undefined {
  if (location.kind === undefined || location.gitDir === undefined || location.realRoot === undefined) return undefined;
  return {
    root: location.root,
    gitDir: location.gitDir,
    objectIdLength: location.objectIdLength,
    ceiling: dirname(location.realRoot),
  } as GitScope;
}

/** The first line a `rev-parse --absolute-git-dir` printed is the git dir `scope` named. */
export function witnessed(scope: GitScope, output: string): boolean {
  const first = output.split("\n", 1)[0]?.trim();
  return first !== undefined && first !== "" && real(first) === scope.gitDir;
}

function scopeEnvironment(scope: GitScope): NodeJS.ProcessEnv {
  return { ...gitEnvironment(), GIT_CEILING_DIRECTORIES: scope.ceiling };
}

export type GitRunnerOptions = {
  timeoutMs: number;
  maxBuffer: number;
  env: NodeJS.ProcessEnv;
};

export type GitRunner = (args: string[], options: GitRunnerOptions) => Promise<string>;

export type GitObservationRequest = {
  scope: GitScope;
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

export const DEFAULT_TIMEOUT_MS = 1_500;
export const MAX_BUFFER_BYTES = 4 * 1024 * 1024;
/** Matches the changedFileChanges schema maximum. */
const MAX_OBSERVED_PATHS = 200;

/** Drops every GIT_* variable, so a hook's GIT_DIR or GIT_INDEX_FILE cannot redirect git. */
export function gitEnvironment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    const name = process.platform === "win32" ? key.toUpperCase() : key;
    if (!name.startsWith("GIT_")) env[key] = value;
  }
  return { ...env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0" };
}

/** Literal pathspecs, no fsmonitor daemon, raw (unquoted) paths, rooted at the project. */
export function baseArguments(rootPath: string): string[] {
  return ["--literal-pathspecs", "-c", "core.fsmonitor=false", "-c", "core.quotepath=false", "-C", rootPath];
}

export const runGitProcess: GitRunner = (args, options) =>
  new Promise((resolve, reject) => {
    execFile(
      "git",
      args,
      {
        encoding: "utf8",
        windowsHide: true,
        timeout: options.timeoutMs,
        maxBuffer: options.maxBuffer,
        env: options.env,
      },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    );
  });

export type GitHead = { branch?: string; commitSha?: string };

/**
 * What one synchronous git process gave: its whole output, or that it failed (`overflow`: it wrote past the buffer).
 * A failed process keeps what it printed: `rev-parse --absolute-git-dir --verify -q` prints the git dir and exits 1 for
 * a repository with no commit.
 */
type GitSyncResult = { ok: true; stdout: string } | { ok: false; overflow: boolean; stdout: string };

/** One synchronous git process in `scope`, through the same environment, base arguments and limits as the others. */
export type GitSyncRunner = (
  scope: GitScope,
  args: readonly string[],
  limits?: { timeoutMs?: number; maxBuffer?: number },
) => GitSyncResult;

/** The one place a synchronous git process starts; the `GIT_*` variables and the base arguments are `gitEnvironment`'s. */
export const execGitSync: GitSyncRunner = (scope, args, limits = {}) => {
  try {
    const stdout = execFileSync("git", [...baseArguments(scope.root), ...args], {
      encoding: "utf8",
      windowsHide: true,
      timeout: limits.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      maxBuffer: limits.maxBuffer ?? MAX_BUFFER_BYTES,
      env: scopeEnvironment(scope),
      stdio: ["ignore", "pipe", "ignore"],
    });
    return { ok: true, stdout };
  } catch (error) {
    const failure = error as NodeJS.ErrnoException & { stdout?: string | Buffer };
    return { ok: false, overflow: failure.code === "ENOBUFS", stdout: failure.stdout?.toString() ?? "" };
  }
};

/**
 * The branch and the commit HEAD names in `scope`, or undefined when Git did not use the git dir `locate` named. The
 * commit read is the witness: `rev-parse --absolute-git-dir --verify -q HEAD^{commit}` prints the git dir first, and
 * still prints it when there is no commit yet (exit 1).
 */
export function readGitHeadWithGit(scope: GitScope, timeoutMs = DEFAULT_TIMEOUT_MS): GitHead | undefined {
  const branchRead = execGitSync(scope, ["symbolic-ref", "--short", "-q", "HEAD"], { timeoutMs });
  const commitRead = execGitSync(scope, ["rev-parse", "--absolute-git-dir", "--verify", "-q", "HEAD^{commit}"], {
    timeoutMs,
  });
  if (!witnessed(scope, commitRead.stdout)) return undefined;
  const branch = branchRead.ok ? branchRead.stdout.trim() || undefined : undefined;
  const commit = commitRead.ok ? commitRead.stdout.split("\n")[1]?.trim() : undefined;
  const commitSha = commit && isCommitSha(commit) ? commit.toLowerCase() : undefined;
  return branch || commitSha ? { branch, commitSha } : undefined;
}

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

/** Callers must only pass paths of a project that policy already allows, and a scope of a confirmed checkout. */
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
      runGit([...prefix, "rev-parse", "--absolute-git-dir"], options),
    ]);
    if (
      trackedResult.status === "rejected" ||
      untrackedResult.status === "rejected" ||
      witnessResult.status === "rejected" ||
      !witnessed(request.scope, witnessResult.value)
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
