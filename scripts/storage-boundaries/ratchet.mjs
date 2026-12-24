// The ledger only shrinks: A(h) = V(h), and A(h) ⊆ A(a) for every ancestor a that holds the ledger. A is the list of
// h, V what is measured at h. Cost: O(D x |A|) for D distinct versions of the ledger.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { git, isShallow } from "../../packages/storage/bench/lib/ledger-history.mjs";

export const parseLedger = (text) => new Set(text.split(/\r?\n/).filter((line) => line && !line.startsWith("#")));

/** `new` (measured, not listed), `stale` (listed, gone), `grown` (listed, but an ancestor's ledger did not hold it). */
export function ledgerProblems(repo, path, measured) {
  if (isShallow(repo)) return ["shallow clone: the ancestor ledgers are not there to judge; fetch the full history"];
  if (!existsSync(join(repo, path))) return [`no ledger at ${path}`];
  const ledger = parseLedger(readFileSync(join(repo, path), "utf8"));
  const found = new Set();
  for (const key of measured) if (!ledger.has(key)) found.add(`new ${key}`);
  for (const key of ledger) if (!measured.has(key)) found.add(`stale ${key}`);
  const seen = new Set();
  for (const commit of git(repo, ["rev-list", "--full-history", "HEAD", "--", path]).split("\n").filter(Boolean)) {
    const blob = git(repo, ["ls-tree", commit, "--", path]).split(/\s+/)[2];
    if (!blob || seen.has(blob)) continue;
    seen.add(blob);
    const old = parseLedger(git(repo, ["cat-file", "blob", blob]));
    for (const key of ledger) if (!old.has(key)) found.add(`grown ${key}`);
  }
  return [...found].sort();
}
