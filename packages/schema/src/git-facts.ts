/*
 * The predicates of the Git facts that enter the system: a commit id, a branch name and a linked worktree's name. Each
 * is a pure function of the string, defined for every string, and every writer reads these and no copy of them: the
 * write schemas, the observed values, the import and the stored checkout. What needs a repository (that a prefix
 * names one commit that exists) is not here, it is asked of Git (`packages/storage/src/git-facts.ts`).
 */

/** A complete object id: SHA-1 (40) or SHA-256 (64) hex. Sent in any case, stored in lower case. */
const FULL_OID_PATTERN = /^(?:[0-9a-fA-F]{40}|[0-9a-fA-F]{64})$/;

/**
 * A commit id as sent or filtered by: 7 to 64 hex digits, a full id or the prefix of one. The shortest is Git's usual
 * abbreviation; below it a prefix names too many objects to be a claim worth keeping. Unanchored, for a reader that
 * looks for one inside a longer string.
 */
export const COMMIT_PREFIX_SOURCE = "[0-9a-fA-F]{7,64}";

/** `COMMIT_PREFIX_SOURCE` as the whole string: what the write schemas and the read filter hold. */
export const COMMIT_PREFIX_PATTERN = new RegExp(`^${COMMIT_PREFIX_SOURCE}$`);

export const COMMIT_PREFIX_MESSAGE = "commitSha must be 7 to 64 hexadecimal characters.";

/** The longest branch name a write takes. */
export const MAX_BRANCH_LENGTH = 300;

/** The longest worktree name: a file name, which is what Git names a linked worktree's folder by. */
export const MAX_WORKTREE_NAME_LENGTH = 255;

/** A complete object id (any case). */
export function isFullOid(value: string): boolean {
  return FULL_OID_PATTERN.test(value);
}

/** A full object id or the prefix of one (`COMMIT_PREFIX_PATTERN`). */
export function isCommitPrefix(value: string): boolean {
  return COMMIT_PREFIX_PATTERN.test(value);
}

// A control character or space, and the characters `git check-ref-format` refuses anywhere in a name.
// eslint-disable-next-line no-control-regex
const REF_FORBIDDEN = /[\u0000-\u0020\u007f~^:?*[\\]/u;

/**
 * Whether `git branch <name>` would take the name: `git check-ref-format --branch` less the expansion of `@{-N}`, which
 * `@{` rules out here. The rules of `refs/heads/<name>`, one scan: no `..`, `@{` or `//`; no forbidden character; no
 * leading `-` (an option) or `/`, no trailing `/` or `.`; no component that starts with `.` or ends with `.lock`; and
 * not `HEAD`. At most `MAX_BRANCH_LENGTH` characters, so the answer is defined for any string.
 */
export function isValidBranchName(name: string): boolean {
  if (name.length === 0 || name.length > MAX_BRANCH_LENGTH) return false;
  if (name === "HEAD" || name.startsWith("-") || name.startsWith("/") || name.endsWith("/") || name.endsWith(".")) {
    return false;
  }
  if (REF_FORBIDDEN.test(name) || name.includes("..") || name.includes("@{") || name.includes("//")) return false;
  return name.split("/").every((part) => !part.startsWith(".") && !part.endsWith(".lock"));
}

// eslint-disable-next-line no-control-regex
const WORKTREE_FORBIDDEN = /[/\\\u0000-\u001f\u007f]/u;

/**
 * Whether `name` is one path segment that can name a linked worktree (the folder `<common dir>/worktrees/<name>`):
 * 1 to 255 characters, no separator and no control character, not `.` or `..`. Counted in code points, as SQLite's
 * `length()` counts the stored name.
 */
export function isWorktreeName(name: string): boolean {
  if (name === "." || name === ".." || WORKTREE_FORBIDDEN.test(name)) return false;
  let length = 0;
  for (const _ of name) {
    length += 1;
    if (length > MAX_WORKTREE_NAME_LENGTH) return false;
  }
  return length > 0;
}
