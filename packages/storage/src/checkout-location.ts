import {
  closeSync,
  existsSync,
  fstatSync,
  lstatSync,
  openSync,
  opendirSync,
  readSync,
  realpathSync,
  statSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { ProjectGrant, ProjectRecord } from "@work-intelligence/core";
import { isWorktreeName } from "@work-intelligence/schema";
import { stampOf, type Stamped } from "./observation-stamp.js";

/*
 * Where a request stands in a repository, read from the files Git keeps and with no Git process (#706).
 *
 *   D(c)      = c/.git when it is a folder (a link to one is followed); the folder its `gitdir: ` line names when it is a
 *               file (a relative path is taken from real(c), where Git stands)
 *   G(c)      = D/commondir (relative to D) when that file exists, else D
 *   kind(c)   = main        ⟺ D = G ∧ G is not bare
 *             = linked:<n>  ⟺ D = G/worktrees/<n> ∧ valid(n) ∧ real(resolve(D, read(D/gitdir))) = real(c/.git)
 *             = ⊥           otherwise
 *   bare(G)   ∈ {true, false, unknown}   unknown: G/config cannot be read, or has no `core.bare` Git could read as a boolean
 *   peek(G)   ∈ {none, some, unknown}    one step of a walk of G/worktrees: none = absent or empty, some = a first entry
 *   census(G) = multi     ⟺ bare = false ∧ peek = some         the main checkout and at least one more
 *             = sole      ⟺ bare = false ∧ peek = none
 *             = unknown   otherwise                            a read that failed is not "there is none"
 *
 * Only a `main` checkout has a census (the checkout it counts is ω itself), and it never looks at a folder's name: a
 * submodule or a `--separate-git-dir` checkout is `main` (D = G) and is counted like any other. An entry Git has not
 * pruned counts. The back-pointer is what a repository itself says of the folder: a copied pointer file or a worktree
 * moved by hand is ⊥, so it is not observed. Only small files are read (64 KiB each), the walk stops at the first entry
 * (O(1), whatever the number of worktrees), and any read that fails makes the folder ⊥ or the census unknown: the
 * function does not throw, whatever the folder holds.
 */

const MAX_FILE_BYTES = 64 * 1024;

/** What is known of the other checkouts of a repository whose main checkout is ω. */
type Census = "sole" | "multi" | "unknown";

/** `main`, `linked`, or `undefined` for a folder that is not a checkout (the receipt's `position` writes it `none`). */
type CheckoutKind = "main" | "linked";

interface CheckoutLocation {
  /** The folder that was asked of `locateFolder`. */
  readonly root: string;
  readonly kind: CheckoutKind | undefined;
  /** `main` or `linked:<name>`: what `sessions.checkout` stores. `undefined` when `kind` is. */
  readonly label: string | undefined;
  /** D(ω) and G(ω), when ω is a checkout. */
  readonly gitDir: string | undefined;
  readonly commonDir: string | undefined;
  /** real(ω), the folder Git stands in: undefined when ω cannot be resolved. */
  readonly realRoot: string | undefined;
  /** Whether the main checkout ω is the only one (`sole`), is not (`multi`), or that could not be told. Only `main` has one. */
  readonly census: Census;
  /**
   * What tells a linked worktree from one made again under the same name: the modification time of `D/commondir`, in
   * nanoseconds. Git writes that file when it adds the worktree and not after (commit, gc, repair and move leave it).
   * A main checkout has no such file and a repository has only one, so it is the fixed `main`.
   */
  readonly created: string | undefined;
  /** The length of an object id in the repository: 64 when its config names `sha256`, 40 when it does not, undefined when unread. */
  readonly objectIdLength: 40 | 64 | undefined;
}

/** What `locateFolder` found of a checkout, without the folder it was asked of: a reader of a checkout never holds a path to read files by. */
export type CheckoutFacts = Omit<CheckoutLocation, "root">;

/**
 * Where a request stands (the only constructor is `standIn`):
 *
 *   root      ω: the folder the request names. The base of every path, of the handoff discovery and of the gate.
 *   realRoot  real(ω): the folder Git stands in (`stand`).
 *   subtree   S = posix(relative(real(C), real(ω))): "" when ω is the checkout itself; undefined when ω or C cannot be
 *             resolved, or ω is not in C.
 *   checkout  what `locateFolder(C)` found: kind, label, census, git dir, common dir, real(C) (`top`), object id length.
 *
 * ω and C are two values with two types: a reader of a checkout fact must write `standing.checkout.*`, and a path
 * function that is handed `standing.checkout.realRoot` by mistake is the one thing the types do not stop.
 */
export interface Standing extends Stamped {
  readonly root: string;
  readonly realRoot: string | undefined;
  readonly subtree: string | undefined;
  readonly checkout: CheckoutFacts;
}

/** What `locate` reads of a policy decision: the folder the request named, and the checkout the user granted its project. */
export interface LocatedDecision {
  canonicalRoot: string;
  project?: ProjectRecord;
  grant?: ProjectGrant;
}

/** The text of a small regular file, or undefined. */
function readSmall(path: string): string | undefined {
  let descriptor: number | undefined;
  try {
    descriptor = openSync(path, "r");
    const status = fstatSync(descriptor);
    if (!status.isFile() || status.size > MAX_FILE_BYTES) return undefined;
    const buffer = Buffer.alloc(status.size);
    readSync(descriptor, buffer, 0, status.size, 0);
    return buffer.toString("utf8");
  } catch {
    return undefined;
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
  }
}

/** real(p): the path as the file system writes it, or undefined when it cannot be resolved. */
export function real(path: string): string | undefined {
  try {
    return realpathSync.native(path);
  } catch {
    return undefined;
  }
}

function isFolder(path: string): boolean {
  try {
    return lstatSync(path).isDirectory();
  } catch {
    return false;
  }
}

interface RepositoryConfig {
  /** `undefined` when the file names no `core.bare` Git would read as a boolean. */
  bare: boolean | undefined;
  objectIdLength: 40 | 64;
}

/** Git's reading of a boolean value, or undefined. */
function configBoolean(value: string): boolean | undefined {
  if (/^(true|yes|on|1)$/.test(value)) return true;
  if (/^(false|no|off|0)$/.test(value)) return false;
  return undefined;
}

/** `core.bare` and `extensions.objectformat` of `<common dir>/config`; undefined when the file cannot be read. */
function readConfig(commonDir: string): RepositoryConfig | undefined {
  const text = readSmall(join(commonDir, "config"));
  if (text === undefined) return undefined;
  let section = "";
  let bare: boolean | undefined;
  let objectIdLength: 40 | 64 = 40;
  for (const line of text.split(/\r?\n/)) {
    const header = /^\s*\[\s*([A-Za-z0-9.-]+)/.exec(line);
    if (header) {
      section = header[1]!.toLowerCase();
      continue;
    }
    const entry = /^\s*([A-Za-z]+)\s*=\s*"?([A-Za-z0-9]+)"?\s*(?:[#;].*)?$/.exec(line);
    if (!entry) {
      // A key with no `=` is `true` for Git.
      if (section === "core" && /^\s*bare\s*(?:[#;].*)?$/i.test(line)) bare = true;
      continue;
    }
    const key = entry[1]!.toLowerCase();
    const value = entry[2]!.toLowerCase();
    if (section === "core" && key === "bare") bare = configBoolean(value);
    if (section === "extensions" && key === "objectformat") objectIdLength = value === "sha256" ? 64 : 40;
  }
  return { bare, objectIdLength };
}

/** What a walk of `<common dir>/worktrees` found: at most `limit` names, whether there were more, whether the walk failed. */
interface WorktreeNames {
  readonly names: string[];
  readonly more: boolean;
  readonly failed: boolean;
}

/**
 * The entries of `<common dir>/worktrees`, read one at a time and stopped at `limit + 1`: an early-terminating walk,
 * O(limit) whatever the folder holds. An absent folder is none; any other failure is `failed`, which is not none. The
 * one walk of that folder: the census asks for one entry, `entries(G)` for every one up to its limit.
 * @internal test-only outside this module.
 */
export function worktreeNames(commonDir: string, limit: number): WorktreeNames {
  let directory;
  try {
    directory = opendirSync(join(commonDir, "worktrees"));
  } catch (error) {
    const absent = (error as NodeJS.ErrnoException).code === "ENOENT";
    return { names: [], more: false, failed: !absent };
  }
  const names: string[] = [];
  try {
    for (;;) {
      const entry = directory.readSync();
      if (entry === null) return { names, more: false, failed: false };
      if (names.length === limit) return { names, more: true, failed: false };
      names.push(entry.name);
    }
  } catch {
    return { names: [], more: false, failed: true };
  } finally {
    try {
      directory.closeSync();
    } catch {
      // Nothing is left to read.
    }
  }
}

const NOT_A_CHECKOUT = (root: string, realRoot?: string): CheckoutLocation => ({
  root,
  kind: undefined,
  label: undefined,
  gitDir: undefined,
  commonDir: undefined,
  realRoot,
  census: "unknown",
  created: undefined,
  objectIdLength: undefined,
});

/**
 * The location of the folder `root`. Total: a folder that cannot be read, or is not a checkout, has no kind.
 * @internal test-only: a reader takes `locate(decision)`, which is the one source of ω.
 */
export function locateFolder(root: string): CheckoutLocation {
  try {
    const realRoot = real(root);
    if (realRoot === undefined) return NOT_A_CHECKOUT(root);
    const dotGit = join(root, ".git");
    let gitDir: string | undefined;
    let status;
    try {
      // A link is followed, as Git does: `.git` may be a link to a folder or to a pointer file.
      status = statSync(dotGit);
    } catch {
      return NOT_A_CHECKOUT(root, realRoot);
    }
    if (status.isDirectory()) {
      gitDir = dotGit;
    } else if (status.isFile()) {
      // Git's own reading: the line starts with `gitdir: `, and only the line end is dropped from the path.
      const pointer = /^gitdir: ([^\r\n]+)[\r\n]*$/.exec(readSmall(dotGit) ?? "");
      if (!pointer) return NOT_A_CHECKOUT(root, realRoot);
      gitDir = resolve(realRoot, pointer[1]!);
    } else {
      return NOT_A_CHECKOUT(root, realRoot);
    }
    const realGitDir = real(gitDir);
    if (realGitDir === undefined || !isFolder(realGitDir)) return NOT_A_CHECKOUT(root, realRoot);

    const commondirText = readSmall(join(realGitDir, "commondir"));
    const realCommon = commondirText === undefined ? realGitDir : real(resolve(realGitDir, commondirText.trim()));
    if (realCommon === undefined) return NOT_A_CHECKOUT(root, realRoot);
    const config = readConfig(realCommon);

    let kind: CheckoutKind | undefined;
    let label: string | undefined;
    if (realGitDir === realCommon) {
      if (config?.bare !== true) {
        kind = "main";
        label = "main";
      }
    } else {
      const name = basename(realGitDir);
      const backPointer = readSmall(join(realGitDir, "gitdir"));
      const named = backPointer === undefined ? undefined : real(resolve(realGitDir, backPointer.trim()));
      if (
        dirname(realGitDir) === join(realCommon, "worktrees") &&
        isWorktreeName(name) &&
        named !== undefined &&
        named === real(dotGit)
      ) {
        kind = "linked";
        label = `linked:${name}`;
      }
    }
    if (kind === undefined) return { ...NOT_A_CHECKOUT(root, realRoot), objectIdLength: config?.objectIdLength };

    const created =
      kind === "main" ? "main" : String(statSync(join(realGitDir, "commondir"), { bigint: true }).mtimeNs);
    let census: Census = "unknown";
    if (kind === "main" && config?.bare === false) {
      const peek = worktreeNames(realCommon, 1);
      census = peek.failed ? "unknown" : peek.names.length > 0 || peek.more ? "multi" : "sole";
    }
    return {
      root,
      kind,
      label,
      gitDir: realGitDir,
      commonDir: realCommon,
      realRoot,
      census,
      created,
      objectIdLength: config?.objectIdLength,
    };
  } catch {
    return NOT_A_CHECKOUT(root);
  }
}

/*
 * The checkouts of one repository, for a folder that is not registered itself (#706 A4):
 *
 *   provenMain(G)  ⟺ basename(G) = ".git" ∧ dirname(G) is a main checkout whose common dir is G
 *   path(n)        = dirname(resolve(G/worktrees/n, read(G/worktrees/n/gitdir)))
 *   entries(G)     = ( provenMain(G) ? { dirname(G) } : ∅ ) ∪ { path(n) : n ∈ worktreeNames(G, 256) }
 *                    undefined when the walk failed or holds more than 256 names: it fails closed, never a partial set
 *
 *   Verified(G)    = { real(e) : e ∈ entries(G) ∧ kind(e) ≠ ⊥ ∧ G(e) = G }
 *   Member(c, G)   ⟺ real(c) ∈ Verified(G)
 *
 * That Git can read a folder as a checkout does not make the folder one the repository names: a folder whose `.git`
 * links to the `.git` of a worktree, or of the main checkout, passes `locateFolder` and is in no entry. A main checkout
 * whose git dir is kept elsewhere is no entry either, so it is not a member unless it is registered itself.
 *
 * No Git process is started; at most 256 names and, for each, the small files of one checkout are read.
 */

const MAX_WORKTREES = 256;

function entriesOf(commonDir: string): string[] | undefined {
  const { names, more, failed } = worktreeNames(commonDir, MAX_WORKTREES);
  if (more || failed) return undefined;
  const paths: string[] = [];
  const main = dirname(commonDir);
  if (basename(commonDir) === ".git") {
    const location = locateFolder(main);
    if (location.kind === "main" && location.commonDir === commonDir) paths.push(main);
  }
  for (const name of names) {
    const admin = join(commonDir, "worktrees", name);
    const pointer = readSmall(join(admin, "gitdir"));
    if (pointer !== undefined) paths.push(dirname(resolve(admin, pointer.trim())));
  }
  return paths;
}

/** The other verified checkouts, as real paths, of the repository `root` is one of, and that repository's common dir. */
export interface Repository {
  readonly commonDir: string;
  readonly others: string[];
}

/** `undefined` when `root` is not a member of a repository or the entries of that repository cannot all be told. */
export function repositoryOf(root: string): Repository | undefined {
  const { commonDir, realRoot, kind } = locateFolder(root);
  if (commonDir === undefined || kind === undefined) return undefined;
  const verified = entriesOf(commonDir)?.flatMap((entry) => {
    const location = locateFolder(entry);
    return location.kind !== undefined && location.commonDir === commonDir ? [location.realRoot!] : [];
  });
  if (!verified?.includes(realRoot!)) return undefined;
  return { commonDir, others: verified.filter((entry) => entry !== realRoot) };
}

/** The other checkout of the repository of `root` that carries `label` (`main` or `linked:<n>`), while one does. */
function folderOfLabel(root: string, label: string): string | undefined {
  const repository = repositoryOf(root);
  return repository?.others.find((entry) => locateFolder(entry).label === label);
}

/**
 * folder(s): the folder a record was made in, told from the record and not from the project's registered root:
 *
 *   r(p)          a project inside a granted checkout, a record with no checkout kind, or r(p) is of the record's kind
 *   path(n), main the checkout of r(p)'s repository that carries the record's label, while it still does
 *   undefined     no checkout does any more: nothing is observed for the record and no start time is reset
 */
export function folderOfRecord(root: string, label: string | null, checkoutRoot: string | null): string | undefined {
  if (checkoutRoot !== null || label === null || locateFolder(root).label === label) return root;
  return folderOfLabel(root, label);
}

/**
 * Where a request stands that has no folder to observe: `root` stays the base of its paths, nothing of Git is read.
 */
export function unobservedAt(root: string): Standing {
  const { root: _asked, ...checkout } = NOT_A_CHECKOUT(root);
  return { root, realRoot: undefined, subtree: undefined, checkout };
}

/** The nearest folder at or above `folder` that holds a Git entry: stats only, nothing of it is read. */
export function checkoutAbove(folder: string): string | undefined {
  for (let current = resolve(folder); ; current = dirname(current)) {
    if (existsSync(join(current, ".git"))) return current;
    if (dirname(current) === current) return undefined;
  }
}

/**
 * inside(x) ⟺ x ≠ "" ∧ x is relative ∧ no segment of x is ".." or empty. By segments, not by text: `..foo` is a name,
 * and a folder whose name starts like another's is not in it.
 */
export function inside(path: string): boolean {
  return !isAbsolute(path) && path.split("/").every((segment) => segment !== "" && segment !== "..");
}

/** S, or undefined. Both ends are real paths, so a link that leaves the checkout is outside it (Windows: another drive too). */
function subtreeOf(top: string | undefined, stand: string | undefined): string | undefined {
  if (top === undefined || stand === undefined) return undefined;
  const path = relative(top, stand).replaceAll(sep, "/");
  return path === "" || inside(path) ? path : undefined;
}

/**
 * ownsGitDir(c) ⟺ kind(c) = linked ∨ G(c) = real(c)/.git: the repository's worktrees are this folder's to speak for. A
 * submodule and a `--separate-git-dir` checkout are `main` and keep their git dir somewhere else.
 */
export function ownsGitDir({ kind, commonDir, realRoot }: CheckoutFacts): boolean {
  if (kind === "linked") return true;
  return commonDir !== undefined && basename(commonDir) === ".git" && dirname(commonDir) === realRoot;
}

/** Where a request that names `root` (ω) stands when its checkout is `checkoutRoot` (C). */
export function standIn(root: string, checkoutRoot: string): Standing {
  const { root: _asked, ...checkout } = locateFolder(checkoutRoot);
  const realRoot = checkoutRoot === root ? checkout.realRoot : real(root);
  return { root, realRoot, subtree: subtreeOf(checkout.realRoot, realRoot), checkout };
}

/**
 * Where a request that passed the policy gate stands. The one source of the folder every observation reads:
 *
 *   ω = the folder the request names     C = grant.checkoutRoot ?? ω
 *
 * ω stays the base of every path; only what Git is read in changes with a grant. A reader takes `locate(decision)`, never
 * the registered root of the project. A project registered through a Windows junction is not observed: Git does not
 * resolve the junction it is started in, so the witness does not match and the facts are `unreadable`.
 */
export function locate({ canonicalRoot, project, grant }: LocatedDecision): Standing {
  const standing = standIn(canonicalRoot, grant?.checkoutRoot ?? canonicalRoot);
  return project && grant ? { ...standing, stamp: stampOf(project, grant) } : standing;
}

/**
 * confirmed(q) ⟺ kind(ω) = linked ∨ (kind(ω) = main ∧ census(G) = sole). A request in a linked worktree names it: the
 * folder is that worktree. The registered root of a repository with other checkouts does not say which of them the
 * Agent works in, so what its HEAD shows is not taken for the Agent's; and a census that could not be read is not
 * "there is none".
 */
export function isConfirmedLocation(location: CheckoutFacts): boolean {
  return location.kind === "linked" || (location.kind === "main" && location.census === "sole");
}
