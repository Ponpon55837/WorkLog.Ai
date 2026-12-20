import { closeSync, fstatSync, lstatSync, openSync, readSync, readdirSync, realpathSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { isWorktreeName } from "@work-intelligence/schema";

/*
 * Where a request stands in a repository, read from the files Git keeps and with no Git process (#706).
 *
 *   D(c)    = c/.git when it is a folder; the folder its `gitdir:` line names (relative to c) when it is a file
 *   G(c)    = D/commondir (relative to D) when that file exists, else D
 *   kind(c) = main        ⟺ D = G ∧ G is not bare
 *           = linked:<n>  ⟺ D = G/worktrees/<n> ∧ valid(n) ∧ real(resolve(D, read(D/gitdir))) = real(c/.git)
 *           = ⊥           otherwise
 *   multi(G) ⟺ (a main checkout ? 1 : 0) + |ls G/worktrees| ≥ 2          an entry Git has not pruned counts
 *
 * The back-pointer is what a repository itself says of the folder: a copied pointer file or a worktree moved by hand
 * is ⊥, so it is not observed. A submodule or a `--separate-git-dir` checkout is `main` (D = G), so it reads its HEAD
 * as before. Only small files are read (64 KiB each, 256 worktrees), and any read that fails makes the folder ⊥: the
 * function does not throw, whatever the folder holds.
 */

const MAX_FILE_BYTES = 64 * 1024;
const MAX_WORKTREES = 256;

/** `main`, `linked`, or `undefined` for a folder that is not a checkout (the receipt's `position` writes it `none`). */
type CheckoutKind = "main" | "linked";

export interface CheckoutLocation {
  /** ω: the folder the request names, and the one every observation of it reads. */
  readonly root: string;
  readonly kind: CheckoutKind | undefined;
  /** `main` or `linked:<name>`: what `sessions.checkout` stores. `undefined` when `kind` is. */
  readonly label: string | undefined;
  /** D(ω) and G(ω), when ω is a checkout. */
  readonly gitDir: string | undefined;
  readonly commonDir: string | undefined;
  /** The repository has a second checkout: the main one and a linked one, or two linked ones. */
  readonly multi: boolean;
  /** The length of an object id in the repository: 64 when its config names `sha256`, 40 when it does not, undefined when unread. */
  readonly objectIdLength: 40 | 64 | undefined;
}

/** What `locate` reads of a policy decision: the folder the request named, else the project's registered root. */
export interface LocatedDecision {
  canonicalRoot?: string;
  project?: { rootPath: string };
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

function real(path: string): string | undefined {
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
  bare: boolean;
  objectIdLength: 40 | 64;
}

/** `core.bare` and `extensions.objectformat` of `<common dir>/config`; undefined when the file cannot be read. */
function readConfig(commonDir: string): RepositoryConfig | undefined {
  const text = readSmall(join(commonDir, "config"));
  if (text === undefined) return undefined;
  let section = "";
  let bare = false;
  let objectIdLength: 40 | 64 = 40;
  for (const line of text.split(/\r?\n/)) {
    const header = /^\s*\[\s*([A-Za-z0-9.-]+)/.exec(line);
    if (header) {
      section = header[1]!.toLowerCase();
      continue;
    }
    const entry = /^\s*([A-Za-z]+)\s*=\s*"?([A-Za-z0-9]+)"?\s*(?:[#;].*)?$/.exec(line);
    if (!entry) continue;
    const key = entry[1]!.toLowerCase();
    const value = entry[2]!.toLowerCase();
    if (section === "core" && key === "bare") bare = value === "true";
    if (section === "extensions" && key === "objectformat") objectIdLength = value === "sha256" ? 64 : 40;
  }
  return { bare, objectIdLength };
}

const NOT_A_CHECKOUT = (root: string): CheckoutLocation => ({
  root,
  kind: undefined,
  label: undefined,
  gitDir: undefined,
  commonDir: undefined,
  multi: false,
  objectIdLength: undefined,
});

/** The location of the folder `root`. Total: a folder that cannot be read, or is not a checkout, has no kind. */
export function locateFolder(root: string): CheckoutLocation {
  try {
    const dotGit = join(root, ".git");
    let gitDir: string | undefined;
    let status;
    try {
      status = lstatSync(dotGit);
    } catch {
      return NOT_A_CHECKOUT(root);
    }
    if (status.isDirectory()) {
      gitDir = dotGit;
    } else if (status.isFile()) {
      const pointer = /^gitdir:\s*(.+?)\s*$/m.exec(readSmall(dotGit) ?? "");
      if (!pointer) return NOT_A_CHECKOUT(root);
      gitDir = resolve(root, pointer[1]!);
    } else {
      return NOT_A_CHECKOUT(root);
    }
    const realGitDir = real(gitDir);
    if (realGitDir === undefined || !isFolder(realGitDir)) return NOT_A_CHECKOUT(root);

    const commondirText = readSmall(join(realGitDir, "commondir"));
    const realCommon = commondirText === undefined ? realGitDir : real(resolve(realGitDir, commondirText.trim()));
    if (realCommon === undefined) return NOT_A_CHECKOUT(root);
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
    if (kind === undefined) return { ...NOT_A_CHECKOUT(root), objectIdLength: config?.objectIdLength };

    let entries = 0;
    try {
      entries = readdirSync(join(realCommon, "worktrees")).length;
    } catch {
      entries = 0;
    }
    const hasMain = basename(realCommon) === ".git" && config?.bare !== true;
    const multi = entries > MAX_WORKTREES || (hasMain ? 1 : 0) + entries >= 2;
    return {
      root,
      kind,
      label,
      gitDir: realGitDir,
      commonDir: realCommon,
      multi,
      objectIdLength: config?.objectIdLength,
    };
  } catch {
    return NOT_A_CHECKOUT(root);
  }
}

/**
 * ω for a request that passed the policy gate, and where it stands. The one source of the folder every observation
 * reads: a reader takes `locate(decision).root`, never the registered root of the project. (Until a worktree can be
 * attributed to a project by membership, ω is the registered root.)
 */
export function locate(decision: LocatedDecision): CheckoutLocation {
  return locateFolder(decision.canonicalRoot ?? decision.project?.rootPath ?? "");
}
