import { execFile, execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { isFullOid, isValidBranchName } from "@work-intelligence/schema";
import { isConfirmedLocation, real, type Standing } from "./checkout-location.js";
import type { CommitOid } from "./git-facts.js";
import type { Stamped } from "./observation-stamp.js";
import { assertNoWriteTransaction } from "./sqlite-transaction.js";

/*
 * The one module that starts a Git process for a fact (#706 A3 r5, A4). A fact is a value some Git process printed, and
 * only when every process that printed it ran in the repository `locate` named:
 *
 *   stand = real(ω)   top = real(C)   S = posix(relative(top, stand))      ω the folder the request names, C its checkout
 *   W = witness(scope)   one Git process P0 that discovers the repository (argv = BASE ++ -C ω ++ rev-parse W1 W2 W3 W4 …)
 *                        and prints, as its first four lines, the git dir, the work tree, the common dir and the prefix:
 *                        real(l1) = scope.gitDir ∧ real(l2) = scope.top ∧ real(resolve(scope.stand, l3)) = scope.commonDir
 *                        ∧ real(resolve(scope.top, l4)) = scope.stand
 *   pin(W) = BASE ++ -C stand ++ --git-dir=D ++ --work-tree=top     (D = W.scope.gitDir, both from P0)
 *   ∀ fact f:  f = parse(out(P)) where P = P0 (the lines after the four), or argv(P) = pin(W) ++ sub with sub[0] ∈ Subcommand,
 *              and P starts only after P0 has passed
 *
 * `locate` reads files and Git discovers a repository again from the folder it starts in; the two can differ (an invalid
 * `.git` inside another repository, `core.worktree`, a link, a path that holds the list separator). The four lines are
 * the four things Git decides (the last says where in the work tree it stands), and a process that fails them is
 * dropped whole. S = "" (ω is the checkout) is the case `stand = top`, not another path through the code. Every other
 * process of the observation does not discover anything: it is told the git dir and the work tree P0 reported, and where
 * to stand, so a `.git` that is swapped for another between two processes cannot make one observation read two
 * repositories. Git does not check that a git dir and a work tree belong together, so the triple must come from one
 * P0: `pin` takes only a `Witnessed`, and the one place that makes one is `admit`. `--git-dir` wins over `GIT_DIR`;
 * `-C` stays (a path spec, `--relative` and a listing are relative to it).
 *
 * The types of a fact have one constructor each, in this file, and `tests/storage/git-source-boundary.test.ts` holds the
 * syntax sets that keep it so: the one place a Git process starts (two, one asynchronous and one synchronous), the only
 * places an argv is made (`discoverArguments`, `pin`), the exports, the casts, the files that read `.git`.
 * Cost: a HEAD observation is one process (three when HEAD moves while it is read), a prefix two, a fingerprint two,
 * changed files three (four with a base); the first is always the witness and the others start after it, because a pinned process is not stopped by Git's owner
 * check and runs the repository's configured filters, so P0 must have passed first.
 * What is pinned is the path of the git dir, not the directory. If the git dir is moved away and another repository is
 * put at that path after the witness, the processes that follow read the other one, and Git does not check its owner
 * again. Nothing here detects that (the same as libgit2 and the prompt tools). GIT_CEILING_DIRECTORIES (the folder above
 * top) keeps P0 from running above the checkout; it is a list split at the path separator, so a path that holds one
 * defeats it, which is why the witness, not the ceiling, is the invariant.
 */
declare const gitScopeBrand: unique symbol;
declare const confirmedScopeBrand: unique symbol;
declare const observedCommitBrand: unique symbol;
declare const headObservationBrand: unique symbol;
declare const witnessedBrand: unique symbol;

export interface GitScope extends Stamped {
  readonly [gitScopeBrand]: true;
  /** ω: the folder the witness is started in (`-C`). */
  readonly start: string;
  /** real(ω): the folder every other process stands in (`-C`), and the base of the paths a read prints. */
  readonly stand: string;
  /** real(C): the work tree Git must report. */
  readonly top: string;
  /** real(D(C)): the git dir `locate` named. */
  readonly gitDir: string;
  /** real(G(C)): the common dir `locate` named. */
  readonly commonDir: string;
  /** `main` or `linked:<name>`. */
  readonly label: string;
  /** The length of an object id in the repository, when its config said. */
  readonly objectIdLength: 40 | 64 | undefined;
  /** real(C)'s parent: git does not look in it, or above it. */
  readonly ceiling: string;
}

/** A scope of a checkout the request is confirmed to name (`isConfirmedLocation`): what a HEAD or a change is read in. */
export type ConfirmedScope = GitScope & { readonly [confirmedScopeBrand]: true };

/** A complete commit id a witnessed process printed: only `observeHead` makes one. */
export type ObservedCommit = CommitOid & { readonly [observedCommitBrand]: true };

/** What a witnessed read of HEAD gave: where it was read (`checkout`), and a commit with the branch that names it. */
export interface HeadObservation extends Stamped {
  readonly [headObservationBrand]: true;
  readonly checkout: string;
  readonly commitSha?: ObservedCommit;
  readonly branch?: string;
}

/**
 * A scope whose repository a Git process confirmed (the witness): the only value that opens a pinned process. It holds
 * the scope; its git dir, work tree and standing folder are the scope's `gitDir`, `top` and `stand`, because the witness is that Git reported exactly them.
 */
export interface Witnessed<S extends GitScope = GitScope> {
  readonly [witnessedBrand]: true;
  readonly scope: S;
}

/** The scope of where a request stands, or undefined when it does not stand in a checkout. */
export function gitScope(standing: Standing): GitScope | undefined {
  const { kind, label, gitDir, commonDir, realRoot: top, objectIdLength } = standing.checkout;
  if (kind === undefined || label === undefined || gitDir === undefined || commonDir === undefined) return undefined;
  if (top === undefined || standing.realRoot === undefined || standing.subtree === undefined) return undefined;
  return {
    start: standing.root,
    stand: standing.realRoot,
    top,
    gitDir,
    commonDir,
    label,
    objectIdLength,
    ceiling: dirname(top),
    stamp: standing.stamp,
  } as GitScope;
}

/** The scope of a confirmed checkout, or undefined: the only way to make one, so "confirmed" is not left to the caller. */
export function confirmedScope(standing: Standing): ConfirmedScope | undefined {
  return isConfirmedLocation(standing.checkout) ? (gitScope(standing) as ConfirmedScope | undefined) : undefined;
}

/** The first word of a pinned process: the Git subcommand, so no global option (a second git dir, a work tree, a `-C`) can come before it. */
type Subcommand = "rev-parse" | "merge-base" | "diff" | "ls-files" | "cat-file";
const SUBCOMMANDS: ReadonlySet<string> = new Set<Subcommand>([
  "rev-parse",
  "merge-base",
  "diff",
  "ls-files",
  "cat-file",
]);

type Limits = { timeoutMs?: number; maxBuffer?: number };

/** What one synchronous Git process gave: its whole output, or that it failed (`overflow`: it wrote past the buffer). */
type GitSyncResult = { ok: true; stdout: string } | { ok: false; overflow: boolean; stdout: string };

/** Literal pathspecs, no fsmonitor daemon, raw (unquoted) paths: the head of every argv. */
const BASE = ["--literal-pathspecs", "-c", "core.fsmonitor=false", "-c", "core.quotepath=false"] as const;

/** What a `rev-parse` must print first for its output to count (the four lines of the witness). */
const WITNESS_ARGUMENTS = ["--absolute-git-dir", "--show-toplevel", "--git-common-dir", "--show-prefix"] as const;

const DEFAULT_TIMEOUT_MS = 1_500;
const MAX_BUFFER_BYTES = 4 * 1024 * 1024;

/** The argv of the process that discovers the repository (the witness), the one that is told nothing. */
function discoverArguments(scope: GitScope, extra: readonly string[]): string[] {
  return [...BASE, "-C", scope.start, "rev-parse", ...WITNESS_ARGUMENTS, ...extra];
}

/** The head of the argv of every other process: where to stand, the git dir and the work tree the witness reported, no discovery. */
function pin(witnessed: Witnessed): string[] {
  const { stand, gitDir, top } = witnessed.scope;
  return [...BASE, "-C", stand, `--git-dir=${gitDir}`, `--work-tree=${top}`];
}

/** The argv of a pinned process, after its first word has been checked to be a subcommand. */
function pinnedArguments(witnessed: Witnessed, sub: readonly [Subcommand, ...string[]]): string[] {
  if (!SUBCOMMANDS.has(sub[0])) throw new Error("A pinned git process starts with a subcommand.");
  return [...pin(witnessed), ...sub];
}

/** The environment of every Git process of an observation: no inherited `GIT_*`, and git does not look above the checkout. */
function environmentOf(scope: GitScope): NodeJS.ProcessEnv {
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

/** The options of every Git process: one place, so a caller cannot hand an environment or a stdio in. */
function optionsOf(scope: GitScope, limits: Limits) {
  return {
    encoding: "utf8" as const,
    windowsHide: true,
    timeout: limits.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    maxBuffer: limits.maxBuffer ?? MAX_BUFFER_BYTES,
    env: environmentOf(scope),
  };
}

/** The one place an asynchronous Git process starts. Rejects when the process fails. */
function startGit(argv: string[], limits: Limits, scope: GitScope): Promise<string> {
  assertNoWriteTransaction();
  return new Promise((resolvePromise, reject) => {
    execFile("git", argv, optionsOf(scope, limits), (error, stdout) =>
      error ? reject(error) : resolvePromise(stdout),
    );
  });
}

/** The one place a synchronous Git process starts. A failed process keeps what it printed. */
function startGitSync(argv: string[], limits: Limits, scope: GitScope): GitSyncResult {
  // Before the `try`: a write transaction is the caller's defect, not a Git that could not be read.
  assertNoWriteTransaction();
  try {
    const stdout = execFileSync("git", argv, { ...optionsOf(scope, limits), stdio: ["ignore", "pipe", "ignore"] });
    return { ok: true, stdout };
  } catch (error) {
    const failure = error as NodeJS.ErrnoException & { stdout?: string | Buffer };
    return { ok: false, overflow: failure.code === "ENOBUFS", stdout: failure.stdout?.toString() ?? "" };
  }
}

/** The lines of an output, without line ends and without the empty line after the last one. */
function linesOf(stdout: string): string[] {
  const lines = stdout.split("\n").map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line));
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
}

/**
 * The witnessed repository and the lines after the witness, when the first four lines are the git dir, the work tree,
 * the common dir and the prefix `scope` named; otherwise undefined. Total: fewer than four lines (bare, failure, no
 * output) is undefined. `--git-common-dir` is printed relative to where Git stood and `--show-prefix` relative to the
 * work tree, hence the two `resolve`s; the prefix is empty when ω is the checkout, which is the case `resolve(top, "") =
 * top = stand`. The only place a `Witnessed` is made.
 */
function admit<S extends GitScope>(scope: S, stdout: string): { repository: Witnessed<S>; rest: string[] } | undefined {
  const lines = linesOf(stdout);
  if (lines.length < 4) return undefined;
  const [gitDir, toplevel, common, prefix] = lines as [string, string, string, string];
  if (gitDir === "" || toplevel === "" || common === "") return undefined;
  const same =
    real(gitDir) === scope.gitDir &&
    real(toplevel) === scope.top &&
    real(resolve(scope.stand, common)) === scope.commonDir &&
    real(resolve(scope.top, prefix)) === scope.stand;
  return same ? { repository: { scope } as Witnessed<S>, rest: lines.slice(4) } : undefined;
}

/**
 * The witness, synchronously: the process that discovers the repository, with `extra` arguments after the four. Its
 * `rest` are the lines after the witness. A failed process keeps the lines it printed (`rev-parse HEAD^{commit}` prints
 * the four lines and exits 128 for a repository with no commit); `ok` says whether it succeeded.
 */
export function witnessGitSync<S extends GitScope>(
  scope: S,
  extra: readonly string[] = [],
  limits: Limits = {},
): { repository: Witnessed<S>; rest: string[]; ok: boolean; overflow: boolean } | undefined {
  const result = startGitSync(discoverArguments(scope, extra), limits, scope);
  const admitted = admit(scope, result.stdout);
  return admitted && { ...admitted, ok: result.ok, overflow: !result.ok && result.overflow };
}

/** A process pinned to the witnessed repository, synchronously: `pin(W) ++ sub`. */
export function pinnedGitSync(
  witnessed: Witnessed,
  sub: readonly [Subcommand, ...string[]],
  limits: Limits = {},
): GitSyncResult {
  return startGitSync(pinnedArguments(witnessed, sub), limits, witnessed.scope);
}

/** The witness, asynchronously: the repository, or undefined when the process fails or does not report `scope`'s. */
export async function witnessGit<S extends GitScope>(scope: S, limits: Limits = {}): Promise<Witnessed<S> | undefined> {
  try {
    return admit(scope, await startGit(discoverArguments(scope, []), limits, scope))?.repository;
  } catch {
    return undefined;
  }
}

/** A process pinned to the witnessed repository, asynchronously: `pin(W) ++ sub`. Rejects when the process fails. */
export async function pinnedGit(
  witnessed: Witnessed,
  sub: readonly [Subcommand, ...string[]],
  limits: Limits = {},
): Promise<string> {
  return startGit(pinnedArguments(witnessed, sub), limits, witnessed.scope);
}

const BRANCH_PREFIX = "refs/heads/";

/** What the witness of a HEAD prints after its four lines: the commit, the name, then both twice more. */
const HEAD_ARGUMENTS = ["HEAD^{commit}", "--symbolic-full-name", "HEAD", "HEAD...HEAD"] as const;

/** What HEAD said at one moment: the full name of its ref, `HEAD` or nothing, and the commit when it names one. */
type HeadLines = { ref: string | undefined; id: string | undefined };

/** <n> of `refs/heads/<n>` when Git takes <n> for a branch name. */
function branchOf(ref: string | undefined): string | undefined {
  const name = ref?.startsWith(BRANCH_PREFIX) ? ref.slice(BRANCH_PREFIX.length) : undefined;
  return name !== undefined && isValidBranchName(name) ? name : undefined;
}

/** The lines of `HEAD_ARGUMENTS` as one HEAD, or undefined when they do not all say the same. */
function headOfOneProcess(ok: boolean, [id, ...again]: readonly string[]): HeadLines | undefined {
  // `rev-parse` prints an argument that names no object as it was given, and fails.
  if (!ok) return id === HEAD_ARGUMENTS[0] ? { ref: undefined, id: undefined } : undefined;
  const mergeBase = again.pop();
  const [ref] = again;
  const named = again.length === 0 || (again.length === 3 && again.every((line) => line === ref));
  return id !== undefined && mergeBase === `^${id}` && named ? { ref, id } : undefined;
}

/** HEAD from two more processes: its name, then the commit of the ref it named. Undefined when Git prints more than it is asked. */
function headOfTwoProcesses(repository: Witnessed, limits: Limits): HeadLines | undefined {
  const named = linesOf(pinnedGitSync(repository, ["rev-parse", "--symbolic-full-name", "HEAD"], limits).stdout);
  if (named.length > 1) return undefined;
  const [ref] = named;
  const target = branchOf(ref) === undefined ? "HEAD" : ref;
  const resolved = pinnedGitSync(repository, ["rev-parse", "--verify", "-q", `${target}^{commit}`], limits);
  const output = linesOf(resolved.stdout);
  return output.length > 1 ? undefined : { ref, id: resolved.ok ? output[0] : undefined };
}

/**
 * What HEAD shows in a confirmed checkout, or undefined when the witness fails. One process, the witness itself:
 *
 *   rev-parse W HEAD^{commit} --symbolic-full-name HEAD HEAD...HEAD      prints  W  c  n1  n2 n3  ^m
 *
 *   c        the complete id; `HEAD^{commit}` as it was given, and exit 128, when HEAD names no commit
 *   n1..n3   `refs/heads/<n>` on a branch, `HEAD` when detached, no line when a branch is named HEAD
 *   m        the merge base of the two commits `HEAD...HEAD` resolves, which is that commit when they are one
 *   counts   ⟺  c = m ∧ n1 = n2 = n3
 *
 * Git resolves each argument by reading HEAD again, in the order c, n1, the two commits, n2, n3, so a HEAD that moves
 * meanwhile could give a branch and another's commit. Names and commits alternate, so one switch always shows, and so
 * does a switch there and back. A wrong pair needs three switches between those reads, which one process does in about a
 * millisecond, or one with a rewrite of the branch it moved to; it is then a branch and a commit HEAD had meanwhile.
 * This is a known and accepted limit: over 3,000 reads each, a HEAD switched without a pause gave 1 wrong pair, and one
 * switched every 1 ms or every 5 ms on average gave none; switching by `git checkout` is slower than that.
 * Lines that do not agree, or a process that was stopped, are read again by two processes, which resolve the commit
 * from the branch's full ref: the pair is of one ref whatever HEAD does.
 *
 * A tag named like the branch cannot stand for it, since every name is a full one. A repository with no commit has a
 * checkout and no commit and no branch; a `.git` that Git accepts and whose HEAD names nothing is the same.
 */
export function observeHead(scope: ConfirmedScope, timeoutMs = DEFAULT_TIMEOUT_MS): HeadObservation | undefined {
  const limits = { timeoutMs };
  const witness = witnessGitSync(scope, HEAD_ARGUMENTS, limits);
  if (witness === undefined) return undefined;
  const head = headOfOneProcess(witness.ok, witness.rest) ?? headOfTwoProcesses(witness.repository, limits);
  if (head === undefined) return undefined;
  const id = head.id?.trim();
  const commit =
    id !== undefined && isFullOid(id) && (scope.objectIdLength === undefined || id.length === scope.objectIdLength)
      ? id.toLowerCase()
      : undefined;
  const seen = { checkout: scope.label, ...(scope.stamp === undefined ? {} : { stamp: scope.stamp }) };
  if (commit === undefined) return seen as HeadObservation;
  const branch = branchOf(head.ref);
  return {
    ...seen,
    commitSha: commit as ObservedCommit,
    ...(branch === undefined ? {} : { branch }),
  } as HeadObservation;
}
