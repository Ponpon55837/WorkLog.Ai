// A record made after the fact keeps no commit until its Agent says which one (#674), as an Agent meets it over MCP.
import { execFileSync } from "node:child_process";
import { describe, expect, it, vi } from "vitest";
import { entryComputer, idsOf } from "../helpers/entry-computer.js";
import { gitSpawn } from "../helpers/git-spawn.js";

vi.mock("node:child_process", async (importOriginal) =>
  (await import("../helpers/git-spawn.js")).withGitSpawn(await importOriginal()),
);

const git = (root: string, ...args: string[]): string =>
  execFileSync("git", ["-C", root, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", ...args], {
    encoding: "utf8",
  }).trim();

describe("a backfill and the commit it was made at (#674)", () => {
  it("asks Git nothing, keeps no commit, and is found by the commit its Agent sends afterwards", async () => {
    const { root, agent, finalize } = await entryComputer();
    git(root, "init", "-q", "-b", "main");
    git(root, "commit", "-q", "--allow-empty", "-m", "first");
    const head = git(root, "rev-parse", "HEAD");
    const found = async () =>
      idsOf((await agent("work_list_sessions", { projectRoot: root, commitSha: head })) as { items: [] });

    gitSpawn.reset();
    const id = await finalize("past", {
      startedAt: "2026-01-01T00:00:00.000Z",
      completedAt: "2026-01-01T00:00:00.000Z",
      changedFiles: ["a.txt"],
    });
    expect(gitSpawn.calls).toEqual([]);
    expect(await found()).toEqual([]);

    await agent("work_update_session_metadata", { sessionId: id, git: { commitSha: head, branch: "main" } });
    expect(await found()).toEqual([id]);
  });
});
