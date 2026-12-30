import type { ProjectDataRow, ProjectDataTable } from "@work-intelligence/core";
import { isCommitPrefix, isFullOid, isValidBranchName } from "@work-intelligence/schema/git-facts";

/**
 * An imported Session's Git facts as the predicates take them (`packages/schema/src/git-facts.ts`), the one rule of every
 * writer. The file is not trusted to have been written by this product: a complete commit id and a
 * prefix of at least 7 digits (which older versions stored as sent, kept as the claim it was) are stored in lower case, the
 * one spelling every filter looks for; any other `commit_sha`
 * is stored as NULL. A `git_branch` Git would not take is NULL. `checkout` is not read: where a commit was observed is
 * this machine's own knowledge (a file only says what another machine saw), so an import never writes it, and an update
 * clears it when the file replaces the commit or the branch. A value the rule drops does not refuse the file, which is
 * otherwise whole. Other tables and rows without these columns are returned as they
 * are.
 *
 * The first count of a row is made from the same form (`first-versions.ts`): a value only reading drops makes no other
 * version of a row.
 */
export function importedGitFacts(table: ProjectDataTable, row: ProjectDataRow): ProjectDataRow {
  if (table !== "sessions") return row;
  const commit = row.commit_sha;
  const commitKept =
    commit === undefined || commit === null
      ? commit
      : typeof commit === "string" && isFullOid(commit)
        ? commit.toLowerCase()
        : typeof commit === "string" && isCommitPrefix(commit)
          ? commit.toLowerCase()
          : null;
  const branch = row.git_branch;
  const branchKept =
    branch === undefined || branch === null || (typeof branch === "string" && isValidBranchName(branch))
      ? branch
      : null;
  if (commitKept === commit && branchKept === branch) return row;
  return {
    ...row,
    ...(commitKept === undefined ? {} : { commit_sha: commitKept }),
    ...(branchKept === undefined ? {} : { git_branch: branchKept }),
  };
}
