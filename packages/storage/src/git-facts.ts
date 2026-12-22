import type { FinalizedSessionResult, GitRejectionCode } from "@work-intelligence/core";
import { isCommitPrefix, isFullOid } from "@work-intelligence/schema";
import { isConfirmedLocation, type Standing } from "./checkout-location.js";
import {
  confirmedScope,
  gitScope,
  pinnedGitSync,
  witnessGitSync,
  type ConfirmedScope,
  type HeadObservation,
} from "./git-witness.js";

/*
 * The Git facts a Session stores: a commit id, a branch name. What enters the system as text is first a value that
 * passed the predicates of `packages/schema/src/git-facts.ts`; a commit id that is only a prefix is then asked of the
 * repository, here. The one type a stored commit id can have is `CommitOid`, and only these functions make one, so a
 * writer that is handed a bare string does not compile. An observation is another type: `ObservedCommit` and
 * `HeadObservation` (git-witness.ts) only come out of a witnessed Git process, so a claim is never taken for one.
 */

declare const commitOidBrand: unique symbol;

/** A complete commit id in lower case: what `sessions.commit_sha` holds for any value written since this existed. */
export type CommitOid = string & { readonly [commitOidBrand]: true };

/** The complete id `value` is (lower-cased), or undefined when it is not one. */
export function toCommitOid(value: string): CommitOid | undefined {
  return isFullOid(value) ? (value.toLowerCase() as CommitOid) : undefined;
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
 * The complete commit id a claimed commit id names, or why it names none. `standing` is where git is asked (git runs
 * only where `locate` found a checkout, and only its own git dir is believed: the witness), or `undefined` where
 * nothing can be.
 *
 *   resolve(v) = lower(v)             v a complete id of the repository (its length), no process
 *              = o                    the one object whose id starts with lower(v), when `cat-file -t o` is `commit`
 *              = commit_ambiguous     two or more objects start with it
 *              = commit_not_found     none does, or the one that does is not a commit
 *              = commit_unresolvable  `standing` is no checkout, git fails, or git used another git dir than `locate` named
 *
 * A prefix is a literal prefix of an object id (`rev-parse --disambiguate`, which does not read refs): a branch or tag
 * named like hex never stands for a commit, and a tag's own id never stands for the commit it points at. A prefix costs two
 * processes, a complete id none: a complete id is a claim, stored as sent and not looked up, so the history of another
 * clone, another machine or a shallow clone can be recorded. What is stored is the id Git listed, never the text sent
 * (in a SHA-256 repository a 40-digit prefix is a prefix, not an id).
 */
export function resolveCommit(standing: Standing | undefined, value: string): CommitResolution {
  const prefix = value.toLowerCase();
  if (!isCommitPrefix(prefix)) return rejected("commit_not_found", value);
  if (isFullOid(prefix)) {
    // Through the repository's common directory, so a linked worktree or a submodule of a SHA-256 repository is told too.
    const length = standing?.checkout.objectIdLength;
    if (length === undefined || prefix.length === length) return { ok: true, commitSha: prefix as CommitOid };
  }
  const scope = standing === undefined ? undefined : gitScope(standing);
  if (scope === undefined) return rejected("commit_unresolvable", prefix);
  // The first three lines are the witness (the git dir, the work tree and the common dir Git used). The rest are the
  // objects whose id starts with the prefix.
  const listed = witnessGitSync(scope, [`--disambiguate=${prefix}`], { maxBuffer: LISTING_BUFFER });
  if (listed === undefined) return rejected("commit_unresolvable", prefix);
  if (!listed.ok)
    return listed.overflow ? rejected("commit_ambiguous", prefix) : rejected("commit_unresolvable", prefix);
  const objects = listed.rest.filter((line) => line !== "");
  if (objects.length === 0) return rejected("commit_not_found", prefix);
  if (objects.length > 1) return rejected("commit_ambiguous", prefix);
  const object = objects[0]!.trim();
  if (!isFullOid(object) || !object.toLowerCase().startsWith(prefix)) return rejected("commit_unresolvable", prefix);
  const type = pinnedGitSync(listed.repository, ["cat-file", "-t", object.toLowerCase()]);
  if (!type.ok) return rejected("commit_unresolvable", prefix);
  return type.stdout.trim() === "commit"
    ? { ok: true, commitSha: object.toLowerCase() as CommitOid }
    : rejected("commit_not_found", prefix, true);
}

/**
 * The Git facts a Session stores, in three shapes that cannot be mixed: one observation (checkout, commit and branch of
 * the same read), what an Agent claimed (no checkout), or why nothing is stored. A non-NULL checkout can only come from
 * a `HeadObservation`, which only `git-witness.ts` makes.
 */
export type GitFacts =
  | { readonly observed: HeadObservation; readonly claimed?: never; readonly omitted?: never }
  | { readonly claimed: SentGit; readonly observed?: never; readonly omitted?: never }
  | {
      readonly omitted?: NonNullable<FinalizedSessionResult["gitOmitted"]>;
      readonly observed?: never;
      readonly claimed?: never;
    };

/** Why nothing was stored, when `facts` say so. */
export function gitOmittedOf(
  facts: GitFacts | undefined,
): NonNullable<FinalizedSessionResult["gitOmitted"]> | undefined {
  return facts?.omitted;
}

/** What a request sent of the Git facts, the commit already a complete id (`resolveCommit`). */
export interface SentGit {
  commitSha?: CommitOid;
  branch?: string;
}

/** The three columns stored together: one observation or one claim is the whole of it, never a mix. */
export interface StoredGit {
  commitSha: string | null;
  branch: string | null;
  checkout: string | null;
}

/**
 * The three columns of a Session's Git facts, the only projection of `GitFacts`:
 *
 *   stored(observed o) = (o.commit ?? ⊥, o.branch ?? ⊥, o.checkout)
 *   stored(claimed c)  = (c.commit ?? ⊥, c.branch ?? ⊥, ⊥)
 *   stored(omitted)    = (⊥, ⊥, ⊥)
 */
export function storedGitOf(facts: GitFacts): StoredGit {
  if (facts.observed !== undefined) {
    const { commitSha, branch, checkout } = facts.observed;
    return { commitSha: commitSha ?? null, branch: branch ?? null, checkout };
  }
  if (facts.claimed !== undefined) {
    return { commitSha: facts.claimed.commitSha ?? null, branch: facts.claimed.branch ?? null, checkout: null };
  }
  return { commitSha: null, branch: null, checkout: null };
}

/**
 * G = (commit, branch, checkout) is replaced as a whole, never merged column by column:
 *
 *   next(G, sent) = G                                      nothing sent, or every value sent equals the stored one
 *                 = (sent.commit ?? ⊥, sent.branch ?? ⊥, ⊥)   otherwise, whether G was observed or claimed
 *
 * so a pair never mixes a commit of one reading with a branch of another, and a claim over an observation says no
 * checkout saw the pair. O(1).
 */
export function nextGitFacts(held: StoredGit, sent: SentGit | undefined): StoredGit {
  if (sent === undefined || (sent.commitSha === undefined && sent.branch === undefined)) return held;
  const same =
    (sent.commitSha === undefined || sent.commitSha === held.commitSha) &&
    (sent.branch === undefined || sent.branch === held.branch);
  return same ? held : { commitSha: sent.commitSha ?? null, branch: sent.branch ?? null, checkout: null };
}

/**
 * What a Session holds when it passes from in progress to done, for the finalize that completes a start record and the
 * metadata update that does; one function, so the two cannot disagree:
 *
 *   done(ω, sent, now) = obs(ω)                                 Confirmed(ω) ∧ now (the completion time is the server's), a witnessed read
 *                      = (sent.commit ?? ⊥, sent.branch ?? ⊥)    otherwise, when the request sent one
 *                      = ⊥, with the reason                     otherwise
 *
 * `observe` is asked only for a Confirmed location and a completion that is now: today's HEAD is not the HEAD of a time
 * that was given, and it is not read for a request that did not ask. A request in another checkout of the repository,
 * or one whose census could not be read, has no HEAD to take for the Agent's.
 */
export function completionFacts(
  standing: Standing,
  sent: SentGit | undefined,
  now: boolean,
  observe: (scope: ConfirmedScope) => HeadObservation | undefined,
): GitFacts {
  const { checkout } = standing;
  const confirmed = isConfirmedLocation(checkout);
  const scope = now ? confirmedScope(standing) : undefined;
  const observed = scope ? observe(scope) : undefined;
  if (observed) return { observed };
  if (sent && (sent.commitSha !== undefined || sent.branch !== undefined)) {
    return {
      claimed: {
        ...(sent.commitSha === undefined ? {} : { commitSha: sent.commitSha }),
        ...(sent.branch === undefined ? {} : { branch: sent.branch }),
      },
    };
  }
  // A checkout the request is confirmed to name whose HEAD could not be read (git failed, timed out, or used another
  // repository than `locate` named) has no facts either: unreadable, which is not "nothing to say".
  const omitted: NonNullable<FinalizedSessionResult["gitOmitted"]> | undefined = !now
    ? "backfill"
    : checkout.kind === "main" && checkout.census === "multi"
      ? "multiple_worktrees"
      : (checkout.kind === "main" && checkout.census === "unknown") || confirmed
        ? "unreadable"
        : undefined;
  return omitted ? { omitted } : {};
}
