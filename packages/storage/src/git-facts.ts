import { closeSync, existsSync, fstatSync, openSync, readSync } from "node:fs";
import { join } from "node:path";
import type { GitRejectionCode } from "@work-intelligence/core";
import { isCommitPrefix, isFullOid, isValidBranchName } from "@work-intelligence/schema";
import { execGitSync, type GitSyncRunner } from "./git-change-observation.js";

/*
 * The Git facts a Session stores: a commit id, a branch name. What enters the system as text is first a value that
 * passed the predicates of `packages/schema/src/git-facts.ts`; a commit id that is only a prefix is then asked of the
 * repository, here. The one type a stored commit id can have is `CommitOid`, and only these functions make one, so a
 * writer that is handed a bare string does not compile.
 */

declare const commitOidBrand: unique symbol;

/** A complete commit id in lower case: what `sessions.commit_sha` holds for any value written since this existed. */
export type CommitOid = string & { readonly [commitOidBrand]: true };

/** The complete id `value` is (lower-cased), or undefined when it is not one. */
export function toCommitOid(value: string): CommitOid | undefined {
  return isFullOid(value) ? (value.toLowerCase() as CommitOid) : undefined;
}

/** A branch and a commit as Git showed them, each only when it passed its predicate. */
export interface ObservedGit {
  branch?: string;
  commitSha?: CommitOid;
}

/**
 * What a read of the checkout's HEAD gave, kept to the values the predicates accept: a branch that Git would not take
 * and a commit that is not a complete id are not facts, so they are not returned, and a read that has neither is
 * `undefined`.
 */
export function observedGit(head: { branch?: string; commitSha?: string } | undefined): ObservedGit | undefined {
  if (!head) return undefined;
  const commitSha = head.commitSha === undefined ? undefined : toCommitOid(head.commitSha);
  const branch = head.branch !== undefined && isValidBranchName(head.branch) ? head.branch : undefined;
  return commitSha || branch ? { ...(branch ? { branch } : {}), ...(commitSha ? { commitSha } : {}) } : undefined;
}

/**
 * The folder git is asked in: a folder that is itself a checkout (it holds `.git`), so a plain folder never starts git or
 * reaches the repository above it. `undefined` for any other folder.
 */
export function checkoutFolder(root: string): string | undefined {
  return existsSync(join(root, ".git")) ? root : undefined;
}

const MAX_CONFIG_BYTES = 64 * 1024;

/**
 * The length of an object id in the repository whose `.git` directory is at `folder`: 64 when its `config` names the
 * `sha256` object format, 40 when it does not, and `undefined` when the answer is not in that file (the folder's `.git`
 * is a file that points elsewhere, or `config` cannot be read). Reads one small file; starts no process.
 */
function objectIdLength(folder: string): 40 | 64 | undefined {
  let descriptor: number | undefined;
  try {
    descriptor = openSync(join(folder, ".git", "config"), "r");
    const status = fstatSync(descriptor);
    if (!status.isFile() || status.size > MAX_CONFIG_BYTES) return undefined;
    const buffer = Buffer.alloc(status.size);
    readSync(descriptor, buffer, 0, status.size, 0);
    let section = "";
    for (const line of buffer.toString("utf8").split(/\r?\n/)) {
      const header = /^\s*\[\s*([A-Za-z0-9.-]+)/.exec(line);
      if (header) {
        section = header[1]!.toLowerCase();
        continue;
      }
      const entry = /^\s*objectformat\s*=\s*"?([A-Za-z0-9]+)"?\s*(?:[#;].*)?$/i.exec(line);
      if (section === "extensions" && entry) return entry[1]!.toLowerCase() === "sha256" ? 64 : 40;
    }
    return 40;
  } catch {
    return undefined;
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
  }
}

/** A commit id the repository cannot confirm, with what to tell the Agent. */
export interface GitRejection {
  code: GitRejectionCode;
  reason: string;
  fix: string;
}

export type CommitResolution = { ok: true; commitSha: CommitOid } | { ok: false; rejection: GitRejection };

const PREFIX_REJECTIONS = {
  commit_ambiguous: (prefix: string) => ({
    reason: `The commit id ${prefix} names more than one object in this repository.`,
    fix: "Send the full id (git rev-parse HEAD prints it) or a longer prefix, then send the request again.",
  }),
  commit_not_found: (prefix: string) => ({
    reason: `${prefix} is not a commit in this repository.`,
    fix: "Check the id and send the full commit id, or leave git.commitSha out, then send the request again.",
  }),
  commit_unresolvable: (prefix: string) => ({
    reason: `The commit id ${prefix} is a prefix, and the project folder cannot be asked what it names: it is not a Git checkout, or git could not run.`,
    fix: "Send the full commit id (git rev-parse HEAD prints it), or leave git.commitSha out, then send the request again.",
  }),
} as const satisfies Record<GitRejectionCode, (prefix: string) => { reason: string; fix: string }>;

function rejected(code: GitRejectionCode, prefix: string, notACommit = false): CommitResolution {
  const text = PREFIX_REJECTIONS[code](prefix);
  return {
    ok: false,
    rejection: {
      code,
      reason: notACommit ? `${prefix} names an object that is not a commit.` : text.reason,
      fix: text.fix,
    },
  };
}

/** One object id is 65 bytes with its line end: this buffer holds a few dozen, and more than two are already a tie. */
const LISTING_BUFFER = 4096;

/**
 * The complete commit id a claimed commit id names, or why it names none. `folder` is where git is asked (`checkoutFolder`),
 * or `undefined` where nothing can be.
 *
 *   resolve(v) = lower(v)             v a complete id of the repository (its length), no process
 *              = o                    the one object whose id starts with lower(v), when `cat-file -t o` is `commit`
 *              = commit_ambiguous     two or more objects start with it
 *              = commit_not_found     none does, or the one that does is not a commit
 *              = commit_unresolvable  `folder` is undefined, or git fails
 *
 * A prefix is a literal prefix of an object id (`rev-parse --disambiguate`, which does not read refs): a branch or tag
 * named like hex never stands for a commit, and a tag's own id never stands for the commit it points at. A prefix costs two
 * processes, a complete id none: a complete id is a claim, stored as sent and not looked up, so the history of another
 * clone, another machine or a shallow clone can be recorded. What is stored is the id Git listed, never the text sent
 * (in a SHA-256 repository a 40-digit prefix is a prefix, not an id).
 */
export function resolveCommit(
  folder: string | undefined,
  value: string,
  run: GitSyncRunner = execGitSync,
): CommitResolution {
  const prefix = value.toLowerCase();
  if (!isCommitPrefix(prefix)) return rejected("commit_not_found", value);
  if (isFullOid(prefix)) {
    const length = folder === undefined ? undefined : objectIdLength(folder);
    if (length === undefined || prefix.length === length) return { ok: true, commitSha: prefix as CommitOid };
  }
  if (folder === undefined) return rejected("commit_unresolvable", prefix);
  const listed = run(folder, ["rev-parse", `--disambiguate=${prefix}`], { maxBuffer: LISTING_BUFFER });
  if (!listed.ok)
    return listed.overflow ? rejected("commit_ambiguous", prefix) : rejected("commit_unresolvable", prefix);
  const objects = listed.stdout.split("\n").filter((line) => line !== "");
  if (objects.length === 0) return rejected("commit_not_found", prefix);
  if (objects.length > 1) return rejected("commit_ambiguous", prefix);
  const object = objects[0]!.trim();
  if (!isFullOid(object) || !object.toLowerCase().startsWith(prefix)) return rejected("commit_unresolvable", prefix);
  const type = run(folder, ["cat-file", "-t", object.toLowerCase()]);
  if (!type.ok) return rejected("commit_unresolvable", prefix);
  return type.stdout.trim() === "commit"
    ? { ok: true, commitSha: object.toLowerCase() as CommitOid }
    : rejected("commit_not_found", prefix, true);
}
