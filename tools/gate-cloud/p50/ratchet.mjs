/** Synthetic check of the shrinking formula: A_h = V_h, and A_h ⊆ A_a for every ancestor a that holds the ledger. No product code. */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const repo = mkdtempSync(join(tmpdir(), "ratchet-"));
const git = (...args) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const write = (name, keys) => writeFileSync(join(repo, name), `${[...keys].sort().join("\n")}\n`);
const parse = (text) => new Set(text.split("\n").filter(Boolean));
/** One commit whose measured violations are `measured` and whose ledger is `ledger` (null: no ledger yet). */
function commit(measured, ledger) {
  write("measured", measured);
  if (ledger !== null) write("ledger", ledger);
  git("add", "-A");
  git("commit", "-q", "--allow-empty", "-m", "c");
}
/** The rule. Cost: O(V x |A|) for V distinct ledger versions; git lists the versions. */
function problems() {
  const measured = parse(readFileSync(join(repo, "measured"), "utf8"));
  const ledger = parse(readFileSync(join(repo, "ledger"), "utf8"));
  const found = [];
  for (const key of measured) if (!ledger.has(key)) found.push(`new ${key}`);
  for (const key of ledger) if (!measured.has(key)) found.push(`stale ${key}`);
  const seen = new Set();
  for (const id of git("rev-list", "--full-history", "HEAD", "--", "ledger").split("\n").filter(Boolean)) {
    const blob = git("rev-parse", `${id}:ledger`);
    if (seen.has(blob)) continue;
    seen.add(blob);
    const old = parse(git("cat-file", "blob", blob));
    for (const key of ledger) if (!old.has(key)) found.push(`grown ${key}`);
  }
  return [...new Set(found)].sort();
}
let failed = 0;
const expect = (name, wanted) => {
  const got = problems().join(", ") || "ok";
  if (got !== wanted) failed += 1;
  console.log(`${got === wanted ? "pass" : "FAIL"}\t${name}\t${got}`);
};
git("init", "-q", "-b", "main");
commit(["a", "b", "c"], null);
commit(["a", "b", "c"], ["a", "b", "c"]);
expect("first ledger", "ok");
commit(["a", "b", "c", "d"], ["a", "b", "c"]);
expect("a new edge, ledger untouched", "new d");
commit(["a", "b", "c", "d"], ["a", "b", "c", "d"]);
expect("a new edge written into the ledger", "grown d");
git("reset", "-q", "--hard", "HEAD~2");
commit(["a", "b"], ["a", "b", "c"]);
expect("an edge removed, ledger untouched", "stale c");
git("reset", "-q", "--hard", "HEAD~1");
git("checkout", "-q", "-b", "left");
commit(["b", "c"], ["b", "c"]);
git("checkout", "-q", "-b", "right", "main");
commit(["a", "c"], ["a", "c"]);
expect("one branch removes b", "ok");
git("merge", "-q", "--no-commit", "-s", "ours", "left");
commit(["c"], ["a", "c"]);
expect("merge keeps one side's ledger", "grown a, stale a");
write("ledger", ["c"]);
git("add", "-A");
git("commit", "-q", "--amend", "--no-edit");
expect("merge takes the intersection", "ok");
commit(["a", "c"], ["a", "c"]);
expect("a removed edge comes back", "grown a");
rmSync(repo, { recursive: true, force: true });
console.log(failed === 0 ? "ratchet ok" : `${failed} failed`);
process.exitCode = failed === 0 ? 0 : 1;
