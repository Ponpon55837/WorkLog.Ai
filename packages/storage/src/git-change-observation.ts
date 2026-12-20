import { execFile, execFileSync } from "node:child_process";
import type { ChangedFileChange } from "@work-intelligence/core";
import { changedFileIdentity, isCommitSha } from "./session-record-codecs.js";

export type GitRunnerOptions = {
  timeoutMs: number;
  maxBuffer: number;
  env: NodeJS.ProcessEnv;
};

export type GitRunner = (args: string[], options: GitRunnerOptions) => Promise<string>;

export type GitObservationRequest = {
  rootPath: string;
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

/** What one synchronous git process gave: its whole output, or that it failed (`overflow`: it wrote past the buffer). */
type GitSyncResult = { ok: true; stdout: string } | { ok: false; overflow: boolean };

/** One synchronous git process in `rootPath`, through the same environment, base arguments and limits as the others. */
export type GitSyncRunner = (
  rootPath: string,
  args: readonly string[],
  limits?: { timeoutMs?: number; maxBuffer?: number },
) => GitSyncResult;

/** The one place a synchronous git process starts; the `GIT_*` variables and the base arguments are `gitEnvironment`'s. */
export const execGitSync: GitSyncRunner = (rootPath, args, limits = {}) => {
  try {
    const stdout = execFileSync("git", [...baseArguments(rootPath), ...args], {
      encoding: "utf8",
      windowsHide: true,
      timeout: limits.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      maxBuffer: limits.maxBuffer ?? MAX_BUFFER_BYTES,
      env: gitEnvironment(),
      stdio: ["ignore", "pipe", "ignore"],
    });
    return { ok: true, stdout };
  } catch (error) {
    return { ok: false, overflow: (error as NodeJS.ErrnoException).code === "ENOBUFS" };
  }
};

function runGitSync(rootPath: string, args: string[], timeoutMs: number): string | undefined {
  const result = execGitSync(rootPath, args, { timeoutMs });
  return result.ok ? result.stdout.trim() || undefined : undefined;
}

export function readGitHeadWithGit(rootPath: string, timeoutMs = DEFAULT_TIMEOUT_MS): GitHead | undefined {
  const branch = runGitSync(rootPath, ["symbolic-ref", "--short", "-q", "HEAD"], timeoutMs);
  const commit = runGitSync(rootPath, ["rev-parse", "--verify", "-q", "HEAD^{commit}"], timeoutMs);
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

/** Callers must only pass paths of a project that policy already allows. */
export async function observeGitChangedFileChanges(
  request: GitObservationRequest,
  dependencies: GitObservationDependencies = {},
): Promise<GitObservedChanges | undefined> {
  const runGit = dependencies.runGit ?? runGitProcess;
  const options: GitRunnerOptions = {
    timeoutMs: dependencies.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    maxBuffer: MAX_BUFFER_BYTES,
    env: gitEnvironment(),
  };
  const paths = [...new Set(request.paths)].slice(0, MAX_OBSERVED_PATHS);
  if (paths.length === 0) return undefined;
  const allowed = new Set(paths.map(changedFileIdentity));
  const prefix = baseArguments(request.rootPath);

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
    const [trackedResult, untrackedResult] = await Promise.allSettled([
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
    return { base, changes };
  } catch {
    return undefined;
  }
}
