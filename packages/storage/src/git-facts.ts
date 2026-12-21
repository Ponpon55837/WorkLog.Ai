import type { GitRejectionCode } from "@work-intelligence/core";
import { isCommitPrefix, isFullOid, isValidBranchName } from "@work-intelligence/schema";
import type { CheckoutLocation } from "./checkout-location.js";
import { execGitSync, gitScope, witnessed, type GitSyncRunner } from "./git-change-observation.js";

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
 * The complete commit id a claimed commit id names, or why it names none. `location` is the checkout git is asked in
 * (git runs only where `locate` found a checkout, and only its own git dir is believed: the witness), or `undefined`
 * where nothing can be.
 *
 *   resolve(v) = lower(v)             v a complete id of the repository (its length), no process
 *              = o                    the one object whose id starts with lower(v), when `cat-file -t o` is `commit`
 *              = commit_ambiguous     two or more objects start with it
 *              = commit_not_found     none does, or the one that does is not a commit
 *              = commit_unresolvable  `location` is no checkout, git fails, or git used another git dir than `locate` named
 *
 * A prefix is a literal prefix of an object id (`rev-parse --disambiguate`, which does not read refs): a branch or tag
 * named like hex never stands for a commit, and a tag's own id never stands for the commit it points at. A prefix costs two
 * processes, a complete id none: a complete id is a claim, stored as sent and not looked up, so the history of another
 * clone, another machine or a shallow clone can be recorded. What is stored is the id Git listed, never the text sent
 * (in a SHA-256 repository a 40-digit prefix is a prefix, not an id).
 */
export function resolveCommit(
  location: CheckoutLocation | undefined,
  value: string,
  run: GitSyncRunner = execGitSync,
): CommitResolution {
  const prefix = value.toLowerCase();
  if (!isCommitPrefix(prefix)) return rejected("commit_not_found", value);
  if (isFullOid(prefix)) {
    // Through the repository's common directory, so a linked worktree or a submodule of a SHA-256 repository is told too.
    const length = location?.objectIdLength;
    if (length === undefined || prefix.length === length) return { ok: true, commitSha: prefix as CommitOid };
  }
  const scope = location === undefined ? undefined : gitScope(location);
  if (scope === undefined) return rejected("commit_unresolvable", prefix);
  // The first line is the witness: the git dir Git used. The rest are the objects whose id starts with the prefix.
  const listed = run(scope, ["rev-parse", "--absolute-git-dir", `--disambiguate=${prefix}`], {
    maxBuffer: LISTING_BUFFER,
  });
  if (!witnessed(scope, listed.stdout)) return rejected("commit_unresolvable", prefix);
  if (!listed.ok)
    return listed.overflow ? rejected("commit_ambiguous", prefix) : rejected("commit_unresolvable", prefix);
  const objects = listed.stdout
    .split("\n")
    .slice(1)
    .filter((line) => line !== "");
  if (objects.length === 0) return rejected("commit_not_found", prefix);
  if (objects.length > 1) return rejected("commit_ambiguous", prefix);
  const object = objects[0]!.trim();
  if (!isFullOid(object) || !object.toLowerCase().startsWith(prefix)) return rejected("commit_unresolvable", prefix);
  const type = run(scope, ["cat-file", "-t", object.toLowerCase()]);
  if (!type.ok) return rejected("commit_unresolvable", prefix);
  return type.stdout.trim() === "commit"
    ? { ok: true, commitSha: object.toLowerCase() as CommitOid }
    : rejected("commit_not_found", prefix, true);
}
