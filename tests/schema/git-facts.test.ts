import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import { isCommitPrefix, isFullOid, isValidBranchName, isWorktreeName } from "../../packages/schema/src/git-facts.js";

describe("the predicates of the Git facts", () => {
  it("commit prefixes are 7 to 64 hex digits", () => {
    for (const ok of ["abcdef1", "ABCDEF1", "a".repeat(40), "a".repeat(64)]) expect(isCommitPrefix(ok)).toBe(true);
    for (const bad of ["", "abcdef", "abc", "g".repeat(7), "a".repeat(65), " abcdef1", "abcdef1\n"]) {
      expect(isCommitPrefix(bad)).toBe(false);
    }
    expect(isFullOid("a".repeat(40))).toBe(true);
    expect(isFullOid("a".repeat(64))).toBe(true);
    expect(isFullOid("a".repeat(41))).toBe(false);
  });

  const BRANCHES: Array<[string, boolean]> = [
    ["main", true],
    ["feature/x", true],
    ["@", true],
    ["1234567", true],
    ["a.b", true],
    ["HEAD", false],
    ["", false],
    ["-x", false],
    ["/a", false],
    ["a/", false],
    ["a//b", false],
    ["a..b", false],
    ["a@{b", false],
    ["a b", false],
    ["a~b", false],
    ["a^b", false],
    ["a:b", false],
    ["a?b", false],
    ["a*b", false],
    ["a[b", false],
    ["a\\b", false],
    ["a.lock", false],
    ["x/.hidden", false],
    [".invalid", false],
    ["a.", false],
    ["a\u0007b", false],
  ];
  it("branch names match git check-ref-format --branch", () => {
    for (const [name, expected] of BRANCHES) {
      expect(isValidBranchName(name), name).toBe(expected);
      const { status } = spawnSync("git", ["check-ref-format", "--branch", name], { cwd: tmpdir() });
      if (name !== "") expect(status === 0, `git: ${name}`).toBe(expected);
    }
    expect(isValidBranchName("a".repeat(301))).toBe(false);
  });

  it("worktree names are one path segment", () => {
    for (const ok of ["wt", "my worktree", "日本語"]) expect(isWorktreeName(ok)).toBe(true);
    for (const bad of ["", ".", "..", "a/b", "a\\b", "a\u0000b", "x".repeat(256)])
      expect(isWorktreeName(bad)).toBe(false);
  });
});
