// The boundary ledger only shrinks (scripts/storage-boundaries/ratchet.mjs): the head lists exactly what is measured,
// and holds nothing an ancestor's ledger did not. Each history is one a branch or a merge can make.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ledgerProblems } from "../../scripts/storage-boundaries/ratchet.mjs";
import { execBounded } from "../helpers/bounded-process.js";
import { commands } from "../helpers/process-limit.js";

let repo = "";

const git = (...args: string[]) =>
  execBounded("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], {
    stdio: ["ignore", "pipe", "pipe"],
  });
const write = (keys: string[]) => writeFileSync(join(repo, "ledger"), `${keys.join("\n")}\n`);
/** One commit whose ledger is `ledger`. */
function commit(ledger: string[]) {
  write(ledger);
  git("add", "-A");
  git("commit", "-q", "--allow-empty", "-m", "c");
}
const problems = (measured: string[]) => ledgerProblems(repo, "ledger", new Set(measured));

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), "wi-ratchet-"));
  git("init", "-q", "-b", "main");
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));

describe("boundary ledger history", () => {
  it("accepts a first ledger and refuses a new, grown or stale entry", commands(20), () => {
    commit(["a", "b", "c"]);
    expect(problems(["a", "b", "c"])).toEqual([]);
    expect(problems(["a", "b", "c", "d"])).toEqual(["new d"]);
    commit(["a", "b", "c", "d"]);
    expect(problems(["a", "b", "c", "d"])).toEqual(["grown d"]);
    git("reset", "-q", "--hard", "HEAD~1");
    expect(problems(["a", "b"])).toEqual(["stale c"]);
  });

  it("holds both sides of a merge to their intersection", commands(40), () => {
    commit(["a", "b", "c"]);
    git("checkout", "-q", "-b", "left");
    commit(["b", "c"]);
    git("checkout", "-q", "-b", "right", "main");
    commit(["a", "c"]);
    expect(problems(["a", "c"])).toEqual([]);
    git("merge", "-q", "--no-commit", "-s", "ours", "left");
    commit(["a", "c"]);
    expect(problems(["c"])).toEqual(["grown a", "stale a"]);
    write(["c"]);
    git("add", "-A");
    git("commit", "-q", "--amend", "--no-edit");
    expect(problems(["c"])).toEqual([]);
    commit(["a", "c"]);
    expect(problems(["a", "c"])).toEqual(["grown a"]);
  });

  it("fails on a shallow clone instead of judging the history it lacks", commands(12), () => {
    commit(["a"]);
    commit(["a"]);
    const clone = `${repo}-shallow`;
    try {
      execBounded("git", ["clone", "-q", "--depth", "1", pathToFileURL(repo).href, clone]);
      expect(ledgerProblems(clone, "ledger", new Set(["a"]))).toEqual([expect.stringContaining("shallow clone")]);
    } finally {
      rmSync(clone, { recursive: true, force: true });
    }
  });
});
