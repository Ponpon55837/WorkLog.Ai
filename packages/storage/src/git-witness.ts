import { execFile, execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { isFullOid, isValidBranchName } from "@work-intelligence/schema";
import { isConfirmedLocation, real, type CheckoutLocation } from "./checkout-location.js";
import type { CommitOid } from "./git-facts.js";

/*
 * The one module that makes a Git fact (#706 A3 r4). A fact is a value some Git process printed, and only when that
 * process proved it ran in the repository `locate` named:
 *
 *   F = { HEAD commit, branch, checkout label, changed files, baseline fingerprint, the complete id of a prefix }
 *   ∀ f ∈ F:  f = parse(rest(P)) for a Git process P, and witness(scope, P)
 *   witness(scope, P) ⟺ real(l1) = scope.gitDir ∧ real(l2) = scope.realRoot ∧ real(resolve(scope.realRoot, l3)) = scope.commonDir
 *                        where l1, l2, l3 are the first three lines of P's `rev-parse --absolute-git-dir --show-toplevel --git-common-dir`
 *
 * `locate` reads files and Git discovers a repository again from the folder it starts in; the two can differ (an
 * invalid `.git` inside another repository, `core.worktree`, a link, a path that holds the list separator). The three
 * lines are the three things Git decides: the git dir, the work tree and the common dir. A process that fails them is
 * dropped whole. Nothing that is not the rest of a witnessed process becomes a fact: the types of a fact have one
 * constructor each, in this file, and `tests/storage/git-source-boundary.test.ts` holds the set of files that start Git,
 * read `.git`, or cast to one of them to the one the table of that test names.
 * Cost: no process is added for the changed-file, prefix and fingerprint reads (the three lines are the head of what
 * they already print, one `rev-parse` runs beside the changed-file reads); a HEAD observation is two processes.
 * GIT_CEILING_DIRECTORIES (the folder above ω) keeps Git from running above ω at all; it is a list split at the path
 * separator, so a path that holds one defeats it, which is why the witness, not the ceiling, is the invariant.
 */
declare const gitScopeBrand: unique symbol;
declare const confirmedScopeBrand: unique symbol;
declare const observedCommitBrand: unique symbol;
declare const headObservationBrand: unique symbol;

export interface GitScope {
  readonly [gitScopeBrand]: true;
  /** ω: the folder git is started in (`-C`). */
  readonly root: string;
  /** real(ω): the work tree Git must report. */
  readonly realRoot: string;
  /** real(D(ω)): the git dir `locate` named. */
  readonly gitDir: string;
  /** real(G(ω)): the common dir `locate` named. */
  readonly commonDir: string;
  /** `main` or `linked:<name>`. */
  readonly label: string;
  /** The length of an object id in the repository, when its config said. */
  readonly objectIdLength: 40 | 64 | undefined;
  /** real(ω)'s parent: git does not look in it, or above it. */
  readonly ceiling: string;
}

/** A scope of a checkout the request is confirmed to name (`isConfirmedLocation`): what a HEAD or a change is read in. */
export type ConfirmedScope = GitScope & { readonly [confirmedScopeBrand]: true };

/** A complete commit id a witnessed process printed: only `observeHead` makes one. */
export type ObservedCommit = CommitOid & { readonly [observedCommitBrand]: true };

/** What a witnessed read of HEAD gave: where it was read (`checkout`), and a commit with the branch that names it. */
export interface HeadObservation {
  readonly [headObservationBrand]: true;
  readonly checkout: string;
  readonly commitSha?: ObservedCommit;
  readonly branch?: string;
}

/** The scope of a located checkout, or undefined for a folder that is not one. */
export function gitScope(location: CheckoutLocation): GitScope | undefined {
  const { kind, label, gitDir, commonDir, realRoot } = location;
  if (kind === undefined || label === undefined || gitDir === undefined || commonDir === undefined) return undefined;
  if (realRoot === undefined) return undefined;
  return {
    root: location.root,
    realRoot,
    gitDir,
    commonDir,
    label,
    objectIdLength: location.objectIdLength,
    ceiling: dirname(realRoot),
  } as GitScope;
}

/** The scope of a confirmed checkout, or undefined: the only way to make one, so "confirmed" is not left to the caller. */
export function confirmedScope(location: CheckoutLocation): ConfirmedScope | undefined {
  return isConfirmedLocation(location) ? (gitScope(location) as ConfirmedScope | undefined) : undefined;
}

/** What a `rev-parse` must print first for its output to count (the three lines of the witness). */
export const WITNESS_ARGUMENTS = ["--absolute-git-dir", "--show-toplevel", "--git-common-dir"] as const;

/**
 * The lines after the witness, when the first three are the git dir, the work tree and the common dir `scope` named;
 * otherwise undefined. Total: fewer than three lines (bare, failure, no output) is undefined. `--git-common-dir` is
 * printed relative to where Git ran, hence the `resolve`. Nothing but this function hands back the output of a process.
 */
export function witnessedRest(scope: GitScope, stdout: string): string[] | undefined {
  const lines = stdout.split("\n").map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line));
  if (lines[lines.length - 1] === "") lines.pop();
  if (lines.length < 3) return undefined;
  const [gitDir, toplevel, common] = lines as [string, string, string];
  if (gitDir === "" || toplevel === "" || common === "") return undefined;
  const same =
    real(gitDir) === scope.gitDir &&
    real(toplevel) === scope.realRoot &&
    real(resolve(scope.realRoot, common)) === scope.commonDir;
  return same ? lines.slice(3) : undefined;
}

/** The environment of every Git process of an observation: no inherited `GIT_*`, and git does not look above ω. */
export function scopeEnvironment(scope: GitScope): NodeJS.ProcessEnv {
  return { ...gitEnvironment(), GIT_CEILING_DIRECTORIES: scope.ceiling };
}

/** Drops every GIT_* variable, so a hook's GIT_DIR or GIT_INDEX_FILE cannot redirect git. */
function gitEnvironment(): NodeJS.ProcessEnv {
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

export const DEFAULT_TIMEOUT_MS = 1_500;
export const MAX_BUFFER_BYTES = 4 * 1024 * 1024;

export type GitRunnerOptions = {
  timeoutMs: number;
  maxBuffer: number;
  env: NodeJS.ProcessEnv;
};

export type GitRunner = (args: string[], options: GitRunnerOptions) => Promise<string>;

export const runGitProcess: GitRunner = (args, options) =>
  new Promise((resolvePromise, reject) => {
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
      (error, stdout) => (error ? reject(error) : resolvePromise(stdout)),
    );
  });

/**
 * What one synchronous git process gave: its whole output, or that it failed (`overflow`: it wrote past the buffer).
 * A failed process keeps what it printed: `rev-parse <witness> --verify -q` prints the three lines and exits 1 for a
 * repository with no commit.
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

const BRANCH_PREFIX = "refs/heads/";

/**
 * What HEAD shows in a confirmed checkout, from two witnessed processes, or undefined when either fails its witness:
 *
 *   P1  rev-parse W --symbolic-full-name HEAD       R = `refs/heads/<n>` on a branch, `HEAD` when detached or no commit yet,
 *                                                   nothing when a branch is named HEAD
 *   X   = R when R is `refs/heads/<n>` and <n> is a branch name Git takes, else HEAD
 *   P2  rev-parse W --verify -q X^{commit}          the complete id, or nothing (exit 1) when X names no commit
 *   branch = <n> only when X = R and P2 gave a commit; commit = P2's line, a complete id of the repository's length
 *
 * The commit is resolved from the branch's full ref, not from HEAD, so a branch and a commit are always one pair (a
 * switch between the two processes cannot mix them), and a tag named like the branch cannot stand for it. A repository
 * with no commit has a checkout and no commit and no branch (`symbolic-ref` prints no witness, so the name is not a
 * fact); a `.git` that Git accepts and whose HEAD names nothing is the same.
 */
export function observeHead(scope: ConfirmedScope, timeoutMs = DEFAULT_TIMEOUT_MS): HeadObservation | undefined {
  const named = witnessedRest(
    scope,
    execGitSync(scope, ["rev-parse", ...WITNESS_ARGUMENTS, "--symbolic-full-name", "HEAD"], { timeoutMs }).stdout,
  );
  if (named === undefined || named.length > 1) return undefined;
  const ref = named[0];
  const name = ref?.startsWith(BRANCH_PREFIX) ? ref.slice(BRANCH_PREFIX.length) : undefined;
  const onBranch = name !== undefined && isValidBranchName(name);
  const resolved = execGitSync(
    scope,
    ["rev-parse", ...WITNESS_ARGUMENTS, "--verify", "-q", `${onBranch ? ref : "HEAD"}^{commit}`],
    { timeoutMs },
  );
  const rest = witnessedRest(scope, resolved.stdout);
  if (rest === undefined || rest.length > 1) return undefined;
  const id = resolved.ok ? rest[0]?.trim() : undefined;
  const commit =
    id !== undefined && isFullOid(id) && (scope.objectIdLength === undefined || id.length === scope.objectIdLength)
      ? id.toLowerCase()
      : undefined;
  if (commit === undefined) return { checkout: scope.label } as HeadObservation;
  return {
    checkout: scope.label,
    commitSha: commit as ObservedCommit,
    ...(onBranch ? { branch: name } : {}),
  } as HeadObservation;
}
