import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { canonicalizeProjectRoot } from "../../packages/project-policy/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

/*
 *   project(folder) = the project registered at the folder, whatever Git says there: no commit yet, no remote,
 *   a remote, another remote. The work recorded before a change stays with it, and so does the work after it.
 */

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

const gitEnvironment = () =>
  Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-C", cwd, "-c", "user.name=Fictional", "-c", "user.email=f@example.invalid", ...args], {
    env: gitEnvironment(),
    stdio: ["ignore", "pipe", "ignore"],
    encoding: "utf8",
  }).trim();

async function world({ follow }: { follow: boolean }) {
  const base = makeTemporaryDirectory("work-intelligence-identity-");
  cleanups.push(() => rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const root = join(base, "orchard");
  mkdirSync(root);
  git(root, "init", "-q", "-b", "main");
  const store = new WorkIntelligenceStore(":memory:");
  cleanups.push(() => store.close());
  const { id } = store.addProject("Orchard", root);
  store.updateProject(id, { status: "tracked" });
  if (follow) expect((await store.setProjectFollowWorktrees(id, true)).gitSource.followWorktrees).toBe(true);
  const sessions: string[] = [];
  /** Records one piece of work from the folder as Git has it now. */
  const record = (key: string) => {
    const result = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: key,
      title: `Pruned the ${key} row`,
      summary: `The ${key} row is pruned.`,
      changedFiles: [],
      verification: { status: "not_run" },
    });
    if (result.outcome !== "finalized") throw new Error(`Not recorded: ${result.outcome}`);
    sessions.push(result.session.id);
  };
  /** What an Agent standing in the folder is told: its project, and whose every recorded Session is. */
  const seen = () => ({
    scope: store.resolveProjectScope({ projectRoot: root }),
    projects: store.listProjects().map((project) => project.id),
    owners: sessions.map((session) => store.getSessionById(session)?.projectId),
    listed: store
      .listSessions({ projectId: id })
      .map((session) => session.id)
      .sort(),
  });
  const expected = () => ({
    scope: { projectId: id, projectRoot: canonicalizeProjectRoot(root) },
    projects: [id],
    owners: sessions.map(() => id),
    listed: [...sessions].sort(),
  });
  return { root, record, seen, expected };
}

describe("a project is its folder, not its Git history or its remote", () => {
  it.each([{ follow: false }, { follow: true }])(
    "keeps its id and its work before a commit, with a remote, and with another remote (follows worktrees: $follow)",
    async ({ follow }) => {
      const { root, record, seen, expected } = await world({ follow });

      expect(() => git(root, "rev-parse", "--verify", "HEAD")).toThrow();
      expect(git(root, "remote")).toBe("");
      record("unborn");
      expect(seen()).toEqual(expected());

      git(root, "remote", "add", "origin", "https://example.invalid/first/orchard.git");
      expect(seen()).toEqual(expected());
      record("remote");
      expect(seen()).toEqual(expected());

      git(root, "remote", "set-url", "origin", "https://example.invalid/second/grove.git");
      expect(git(root, "remote", "get-url", "origin")).toBe("https://example.invalid/second/grove.git");
      expect(seen()).toEqual(expected());
      record("moved");
      expect(seen()).toEqual(expected());

      git(root, "commit", "-q", "--allow-empty", "-m", "first");
      record("committed");
      expect(seen()).toEqual(expected());
      expect(expected().owners).toHaveLength(4);
    },
  );
});
