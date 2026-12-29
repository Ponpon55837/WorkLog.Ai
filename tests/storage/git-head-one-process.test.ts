import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { standIn } from "../../packages/storage/src/checkout-location.js";
import { confirmedScope, observeHead } from "../../packages/storage/src/git-witness.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { headOf } from "../helpers/git-scope.js";
import { gitSpawn, isWitnessCall, subcommandOf } from "../helpers/git-spawn.js";
import { git } from "../helpers/monorepo.js";

vi.mock("node:child_process", async (importOriginal) =>
  (await import("../helpers/git-spawn.js")).withGitSpawn(await importOriginal()),
);

/*
 * What a HEAD costs, and that the cost is not paid in a wrong pair. One process prints, after the witness,
 *
 *   c   n1 n2 n3   ^m        c, then n1, then the two commits whose merge base is m, then n2 and n3: read in this order
 *
 * and (branch n1, commit c) counts only when c = m and n1 = n2 = n3. Anything else is read again by two processes that
 * resolve the commit from the full name of the branch.
 */

const cleanups: Array<() => void> = [];
afterEach(() => {
  gitSpawn.reset();
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

function folder(): string {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "work-intelligence-one-process-")));
  cleanups.push(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  return root;
}

const commit = (root: string, message: string): string => {
  git(root, "commit", "-q", "--allow-empty", "-m", message);
  return git(root, "rev-parse", "HEAD");
};

/** `main` two commits long, and a branch `other` at the first of them. */
function repository(...init: string[]) {
  const root = join(folder(), "r");
  mkdirSync(root);
  git(root, "init", "-q", "-b", "main", ...init);
  const first = commit(root, "first");
  git(root, "branch", "other");
  return { root, first, second: commit(root, "second") };
}

const processes = () => gitSpawn.calls.map(subcommandOf);

type Shape = { root: string; expected: { checkout: string; branch?: string; commitSha?: string } };

const shapes: Array<[string, () => Shape]> = [
  [
    "a branch",
    () => {
      const { root, second } = repository();
      return { root, expected: { checkout: "main", branch: "main", commitSha: second } };
    },
  ],
  [
    "a packed branch",
    () => {
      const { root, second } = repository();
      git(root, "pack-refs", "--all", "--prune");
      return { root, expected: { checkout: "main", branch: "main", commitSha: second } };
    },
  ],
  [
    "a branch beside a tag of its name at another commit",
    () => {
      const { root, first, second } = repository();
      git(root, "tag", "main", first);
      return { root, expected: { checkout: "main", branch: "main", commitSha: second } };
    },
  ],
  [
    "files named as the arguments are",
    () => {
      const { root, second } = repository();
      for (const name of ["HEAD", "HEAD^{commit}", "HEAD...HEAD"]) mkdirSync(join(root, name));
      return { root, expected: { checkout: "main", branch: "main", commitSha: second } };
    },
  ],
  [
    "SHA-256",
    () => {
      const { root, second } = repository("--object-format=sha256");
      expect(second).toHaveLength(64);
      return { root, expected: { checkout: "main", branch: "main", commitSha: second } };
    },
  ],
  [
    "a linked worktree",
    () => {
      const { root, first } = repository();
      const linked = join(root, "..", "linked");
      git(root, "worktree", "add", "-q", linked, "other");
      return { root: linked, expected: { checkout: "linked:linked", branch: "other", commitSha: first } };
    },
  ],
  [
    "a detached linked worktree",
    () => {
      const { root, first } = repository();
      const linked = join(root, "..", "linked");
      git(root, "worktree", "add", "-q", "--detach", linked, first);
      return { root: linked, expected: { checkout: "linked:linked", commitSha: first } };
    },
  ],
  [
    "a detached HEAD",
    () => {
      const { root, second } = repository();
      git(root, "checkout", "-q", "--detach");
      return { root, expected: { checkout: "main", commitSha: second } };
    },
  ],
  [
    "a branch named HEAD, which Git gives no name",
    () => {
      const { root, second } = repository();
      git(root, "update-ref", "refs/heads/HEAD", "HEAD");
      git(root, "symbolic-ref", "HEAD", "refs/heads/HEAD");
      return { root, expected: { checkout: "main", commitSha: second } };
    },
  ],
  [
    "no commit yet",
    () => {
      const root = folder();
      git(root, "init", "-q", "-b", "main");
      return { root, expected: { checkout: "main" } };
    },
  ],
  [
    "no commit yet, in a folder with a file named as the first argument is",
    () => {
      const root = folder();
      git(root, "init", "-q", "-b", "main");
      mkdirSync(join(root, "HEAD^{commit}"));
      return { root, expected: { checkout: "main" } };
    },
  ],
];

describe("a HEAD is read by one Git process", () => {
  it.each(shapes)("%s", (_name, make) => {
    const { root, expected } = make();
    gitSpawn.reset();
    expect(headOf(root)).toEqual(expected);
    expect(processes()).toEqual(["witness"]);
  });

  it("a folder inside the checkout", () => {
    const { root, second } = repository();
    const inside = join(root, "inside");
    mkdirSync(inside);
    const scope = confirmedScope(standIn(inside, root))!;
    gitSpawn.reset();
    expect(observeHead(scope)).toEqual({ checkout: "main", branch: "main", commitSha: second });
    expect(processes()).toEqual(["witness"]);
  });

  it("where work starts and where it is finalized, and each read is of now", () => {
    const { root, first, second } = repository();
    const store = new WorkIntelligenceStore(":memory:");
    cleanups.push(() => store.close());
    store.updateProject(store.addProject("Orchard", root).id, { status: "tracked" });
    const start = () => {
      gitSpawn.reset();
      const head = store.observeStart(root)?.head;
      expect(processes()).toEqual(["witness"]);
      return { branch: head?.branch, commitSha: head?.commitSha };
    };
    expect(start()).toEqual({ branch: "main", commitSha: second });
    git(root, "checkout", "-q", "other");
    expect(start()).toEqual({ branch: "other", commitSha: first });
    const third = commit(root, "third");
    expect(start()).toEqual({ branch: "other", commitSha: third });

    gitSpawn.reset();
    const done = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: "one-process",
      title: "Watered the trees",
      summary: "Watered.",
      changedFiles: [],
      verification: { status: "passed" },
    });
    expect(done).toMatchObject({ outcome: "finalized" });
    expect(processes()).toEqual(["witness"]);
  });
});

describe("a HEAD that moves once, or there and back, while it is read is not a wrong pair", () => {
  const MAIN = "refs/heads/main";
  const OTHER = "refs/heads/other";
  type Ids = { first: string; second: string };

  /** The first process printed these lines; when the two that follow read, HEAD is on main, at `second`. */
  const mixed: Array<[string, (ids: Ids) => string[]]> = [
    ["switched after the commit was read", ({ first, second }) => [first, MAIN, MAIN, MAIN, `^${second}`]],
    ["switched after the name was read", ({ first, second }) => [first, OTHER, MAIN, MAIN, `^${second}`]],
    ["switched there and back, seen by the first name alone", ({ first }) => [first, MAIN, OTHER, OTHER, `^${first}`]],
    ["switched there and back, seen by the last name alone", ({ first }) => [first, MAIN, MAIN, OTHER, `^${first}`]],
    ["no common commit", ({ first }) => [first, MAIN, MAIN, MAIN]],
    ["one name of three", ({ second }) => [second, MAIN, `^${second}`]],
    ["nothing after the witness", () => []],
  ];

  const answerWith = (root: string, lines: string[], fail = false) => {
    const witness = [join(root, ".git"), root, ".git", ""];
    const stdout = [...witness, ...lines, ""].join("\n");
    gitSpawn.answer = (call) => (isWitnessCall(call) ? (fail ? { fail, stdout } : stdout) : undefined);
  };

  it.each(mixed)("%s: read again from the branch", (_name, lines) => {
    const { root, first, second } = repository();
    gitSpawn.reset();
    answerWith(root, lines({ first, second }));
    expect(headOf(root)).toEqual({ checkout: "main", branch: "main", commitSha: second });
    expect(processes()).toEqual(["witness", "rev-parse", "rev-parse"]);
  });

  // Measured over 3,000 reads each: 1 such pair when HEAD is switched without a pause, 0 at 1 ms and 0 at 5 ms on average.
  it("known limit: three switches inside one read, about a millisecond, are not seen and give a mixed pair", () => {
    const { root, first } = repository();
    gitSpawn.reset();
    // HEAD on other for the commit, main for the name, other for the two commits, main for the last two names.
    answerWith(root, [first, MAIN, MAIN, MAIN, `^${first}`]);
    expect(headOf(root)).toEqual({ checkout: "main", branch: "main", commitSha: first });
    expect(processes()).toEqual(["witness"]);
  });

  it("a process that was stopped after the commit is read again too", () => {
    const { root, second } = repository();
    gitSpawn.reset();
    answerWith(root, [second], true);
    expect(headOf(root)).toEqual({ checkout: "main", branch: "main", commitSha: second });
    expect(processes()).toEqual(["witness", "rev-parse", "rev-parse"]);
  });

  it("the second reading takes the commit from the branch it named, also when HEAD moves between its processes", () => {
    const { root, first, second } = repository();
    gitSpawn.reset();
    answerWith(root, []);
    gitSpawn.after = (call) => {
      if (call.args.includes("--symbolic-full-name") && !isWitnessCall(call)) git(root, "symbolic-ref", "HEAD", OTHER);
    };
    expect(headOf(root)).toEqual({ checkout: "main", branch: "main", commitSha: second });
    expect(git(root, "rev-parse", "HEAD")).toBe(first);
  });
});
