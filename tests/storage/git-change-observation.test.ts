import { execFileSync } from "node:child_process";
import { mkdirSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { observeGitChangedFileChanges } from "../../packages/storage/src/git-change-observation.js";
import { fakeScope, observed, scopeOf, witnessText } from "../helpers/git-scope.js";
import { gitSpawn, isWitnessCall, subcommandOf } from "../helpers/git-spawn.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

vi.mock("node:child_process", async (importOriginal) =>
  (await import("../helpers/git-spawn.js")).withGitSpawn(await importOriginal()),
);

const tempDirs: string[] = [];

afterEach(() => {
  gitSpawn.reset();
  for (const directory of tempDirs.splice(0)) {
    // Windows releases a directory a moment after the git process that used it exits.
    rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

const fake = fakeScope();

/**
 * Answers instead of Git, where the product starts it (`tests/helpers/git-spawn.ts`); the witness (the three lines of
 * `rev-parse --absolute-git-dir --show-toplevel --git-common-dir`) is what `locate` named unless told otherwise.
 */
function fakeGit(outputs: {
  mergeBase?: string | Error;
  diff?: string | Error;
  others?: string | Error;
  witness?: string | Error;
}) {
  gitSpawn.answer = (call) => {
    const sub = subcommandOf(call);
    const key = sub === "witness" ? "witness" : sub === "merge-base" ? "mergeBase" : sub === "diff" ? "diff" : "others";
    return outputs[key] ?? (key === "witness" ? fake.witness : "");
  };
  const calls = gitSpawn.calls;
  return {
    calls,
    listing: () => calls.filter((call) => !isWitnessCall(call)),
    named: (sub: string) => calls.filter((call) => subcommandOf(call) === sub),
  };
}

/** The head every process but the witness has: the base arguments, then `-C T --git-dir=D --work-tree=T` (D, T from the witness). */
const pinOf = (root: string, gitDir: string) => [
  "--literal-pathspecs",
  "-c",
  "core.fsmonitor=false",
  "-c",
  "core.quotepath=false",
  "-C",
  root,
  `--git-dir=${gitDir}`,
  `--work-tree=${root}`,
];

const request = (paths: string[], baseCommit?: string) => ({
  scope: fake.scope,
  paths,
  baseCommit: baseCommit === undefined ? undefined : observed(baseCommit),
});

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-c", "user.name=Fictional", "-c", "user.email=fictional@example.invalid", ...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();
}

function createRepo(): string {
  const root = makeTemporaryDirectory("work-intelligence-git-observe-");
  tempDirs.push(root);
  git(root, "init", "-q");
  git(root, "config", "commit.gpgsign", "false");
  writeFileSync(join(root, "keep.txt"), "keep\n");
  writeFileSync(join(root, "edit.txt"), "one\n");
  writeFileSync(join(root, "gone.txt"), "gone\n");
  writeFileSync(
    join(root, "old-name.txt"),
    "a distinctive body that is long enough to detect a rename\nline two\nline three\n",
  );
  git(root, "add", ".");
  git(root, "commit", "-q", "-m", "initial");
  return root;
}

describe("observeGitChangedFileChanges parsing", () => {
  it("maps name-status codes, renames, copies, and untracked files, and skips unrequested paths", async () => {
    const diff =
      [
        "A",
        "added.ts",
        "M",
        "edit.ts",
        "T",
        "type.ts",
        "D",
        "removed.ts",
        "R087",
        "before.ts",
        "after.ts",
        "C100",
        "source.ts",
        "copy.ts",
        "U",
        "conflict.ts",
        "M",
        "unrequested.ts",
      ].join("\0") + "\0";
    const { calls, listing } = fakeGit({ diff, others: "fresh.ts\0ignored-extra.ts\0" });
    const paths = ["added.ts", "edit.ts", "type.ts", "removed.ts", "after.ts", "copy.ts", "conflict.ts", "fresh.ts"];

    const observed = await observeGitChangedFileChanges(request(paths));

    expect(observed).toEqual({
      base: "HEAD",
      changes: [
        { path: "added.ts", status: "added" },
        { path: "edit.ts", status: "modified" },
        { path: "type.ts", status: "modified" },
        { path: "removed.ts", status: "deleted" },
        { path: "after.ts", status: "renamed", previousPath: "before.ts" },
        { path: "copy.ts", status: "added" },
        { path: "fresh.ts", status: "added" },
      ],
    });
    // The witness first, then the two reads, each pinned to the git dir and work tree the witness reported.
    expect(calls).toHaveLength(3);
    expect(isWitnessCall(calls[0]!)).toBe(true);
    for (const { args } of listing()) {
      expect(args.slice(0, 9)).toEqual(pinOf(fake.root, fake.gitDir));
      expect(args.slice(args.indexOf("--") + 1)).toEqual(paths);
    }
  });

  it("keeps odd file names intact: spaces, a leading dash, unicode, and a newline", async () => {
    const names = ["with space.ts", "-dash.ts", "資料夾/檔案.ts", "line\nbreak.ts"];
    const diff = names.flatMap((name) => ["M", name]).join("\0") + "\0";
    const { named } = fakeGit({ diff });

    const observed = await observeGitChangedFileChanges(request(names));

    expect(observed?.changes.map((change) => change.path)).toEqual(names);
    const args = named("diff")[0]!.args;
    expect(args[args.indexOf("--") + 1]).toBe("with space.ts");
    expect(args.indexOf("-dash.ts")).toBeGreaterThan(args.indexOf("--"));
  });

  it("uses a valid base commit only while it is an ancestor of HEAD", async () => {
    const base = "a".repeat(40);
    const ok = fakeGit({});
    expect((await observeGitChangedFileChanges(request(["x.ts"], base)))?.base).toBe(base);
    expect(ok.calls).toHaveLength(4);
    expect(isWitnessCall(ok.calls[0]!)).toBe(true);
    expect(ok.calls[1]!.args).toContain("--is-ancestor");
    expect(ok.calls[2]!.args).toContain(base);

    gitSpawn.reset();
    fakeGit({ mergeBase: new Error("not an ancestor") });
    expect((await observeGitChangedFileChanges(request(["x.ts"], base)))?.base).toBe("HEAD");

    gitSpawn.reset();
    const invalid = fakeGit({});
    expect((await observeGitChangedFileChanges(request(["x.ts"], "--upload-pack=x")))?.base).toBe("HEAD");
    expect(invalid.calls).toHaveLength(3);
  });

  it("returns undefined for failures, truncated output, and no paths, and never throws", async () => {
    fakeGit({ diff: new Error("timeout") });
    expect(await observeGitChangedFileChanges(request(["x.ts"]))).toBeUndefined();
    gitSpawn.reset();
    fakeGit({ diff: "R100\0only-one-path\0" });
    expect(await observeGitChangedFileChanges(request(["x.ts"]))).toBeUndefined();
    gitSpawn.reset();
    fakeGit({ others: new Error("exit 128") });
    expect(await observeGitChangedFileChanges(request(["x.ts"]))).toBeUndefined();
    gitSpawn.reset();
    const none = fakeGit({});
    expect(await observeGitChangedFileChanges(request([]))).toBeUndefined();
    expect(none.calls).toHaveLength(0);
  });

  it("caps the requested paths at 200 and runs at most four processes (the witness, the base, two reads)", async () => {
    const paths = Array.from({ length: 250 }, (_, index) => `src/file-${index}.ts`);
    const { calls, named } = fakeGit({});
    await observeGitChangedFileChanges(request(paths, "b".repeat(64)));
    expect(calls).toHaveLength(4);
    const diff = named("diff")[0]!.args;
    expect(diff.slice(diff.indexOf("--") + 1)).toHaveLength(200);
  });

  it("drops every inherited GIT_ variable so another repository cannot be targeted", async () => {
    const inherited = { GIT_DIR: "/fictional/other.git", GIT_WORK_TREE: "/fictional/other", GIT_INDEX_FILE: "/x" };
    const previous = Object.fromEntries(Object.keys(inherited).map((key) => [key, process.env[key]]));
    Object.assign(process.env, inherited, { GIT_CONFIG_COUNT: "1", FICTIONAL_KEEP: "yes" });
    try {
      const { calls } = fakeGit({});
      await observeGitChangedFileChanges(request(["x.ts"]));
      expect(calls.length).toBeGreaterThan(0);
      for (const call of calls) {
        const gitKeys = Object.keys(call.env).filter((key) => key.toUpperCase().startsWith("GIT_"));
        expect(gitKeys.sort()).toEqual(["GIT_CEILING_DIRECTORIES", "GIT_OPTIONAL_LOCKS", "GIT_TERMINAL_PROMPT"]);
        // The one GIT_ variable a request adds: git does not look in the folder above ω, or in anything above it.
        expect(call.env.GIT_CEILING_DIRECTORIES).toBe(dirname(realpathSync.native(fake.root)));
        expect(call.env.FICTIONAL_KEEP).toBe("yes");
      }
    } finally {
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      delete process.env.GIT_CONFIG_COUNT;
      delete process.env.FICTIONAL_KEEP;
    }
  });

  it("passes the timeout and the no-lock, no-prompt environment to every process", async () => {
    const { calls } = fakeGit({});
    await observeGitChangedFileChanges(request(["x.ts"]), { timeoutMs: 321 });
    expect(calls).toHaveLength(3);
    for (const call of calls) {
      expect(call.timeout).toBe(321);
      expect(call.env.GIT_OPTIONAL_LOCKS).toBe("0");
      expect(call.env.GIT_TERMINAL_PROMPT).toBe("0");
      expect(call.maxBuffer).toBeGreaterThan(0);
    }
  });
});

describe("observeGitChangedFileChanges with a real repository", () => {
  it("reports untracked, staged, modified, deleted, and staged-rename paths", async () => {
    const root = createRepo();
    writeFileSync(join(root, "fresh.txt"), "new\n");
    writeFileSync(join(root, "staged.txt"), "staged\n");
    git(root, "add", "staged.txt");
    writeFileSync(join(root, "edit.txt"), "two\n");
    rmSync(join(root, "gone.txt"));
    renameSync(join(root, "old-name.txt"), join(root, "new-name.txt"));
    git(root, "add", "-A", "old-name.txt", "new-name.txt");

    const observed = await observeGitChangedFileChanges({
      scope: scopeOf(root),
      paths: ["fresh.txt", "staged.txt", "edit.txt", "gone.txt", "new-name.txt", "old-name.txt", "keep.txt"],
    });

    expect(observed?.base).toBe("HEAD");
    expect(observed?.changes).toEqual(
      expect.arrayContaining([
        { path: "fresh.txt", status: "added" },
        { path: "staged.txt", status: "added" },
        { path: "edit.txt", status: "modified" },
        { path: "gone.txt", status: "deleted" },
        { path: "new-name.txt", status: "renamed", previousPath: "old-name.txt" },
      ]),
    );
    expect(observed?.changes).toHaveLength(5);
  });

  it("compares with the segment's base commit and falls back to HEAD when it is not an ancestor", async () => {
    const root = createRepo();
    const base = git(root, "rev-parse", "HEAD");
    writeFileSync(join(root, "later.txt"), "later\n");
    writeFileSync(join(root, "edit.txt"), "committed change\n");
    git(root, "add", ".");
    git(root, "commit", "-q", "-m", "work in the segment");

    const paths = ["later.txt", "edit.txt"];
    const sinceBase = await observeGitChangedFileChanges({ scope: scopeOf(root), paths, baseCommit: observed(base) });
    expect(sinceBase?.base).toBe(base);
    expect(sinceBase?.changes).toEqual(
      expect.arrayContaining([
        { path: "later.txt", status: "added" },
        { path: "edit.txt", status: "modified" },
      ]),
    );

    git(root, "checkout", "-q", "--orphan", "other");
    git(root, "commit", "-q", "-m", "unrelated history", "--allow-empty");
    const unrelated = await observeGitChangedFileChanges({ scope: scopeOf(root), paths, baseCommit: observed(base) });
    expect(unrelated?.base).toBe("HEAD");
  });

  it("returns undefined outside a repository and for a repository with no commits", async () => {
    const plain = makeTemporaryDirectory("work-intelligence-git-observe-plain-");
    tempDirs.push(plain);
    writeFileSync(join(plain, "a.txt"), "a\n");
    expect(() => scopeOf(plain)).toThrow("is not a checkout");

    const empty = makeTemporaryDirectory("work-intelligence-git-observe-empty-");
    tempDirs.push(empty);
    git(empty, "init", "-q");
    writeFileSync(join(empty, "a.txt"), "a\n");
    expect(await observeGitChangedFileChanges({ scope: scopeOf(empty), paths: ["a.txt"] })).toBeUndefined();
  });

  it("a subfolder of a repository is no checkout: it has no scope, so nothing above it is observed (ruling-706-monorepo, ruling-a3-rt §1)", async () => {
    const root = createRepo();
    mkdirSync(join(root, "packages", "ledger"), { recursive: true });
    writeFileSync(join(root, "packages", "ledger", "inner.txt"), "inner\n");
    git(root, "add", ".");
    git(root, "commit", "-q", "-m", "add package");
    writeFileSync(join(root, "packages", "ledger", "inner.txt"), "inner changed\n");
    expect(() => scopeOf(join(root, "packages", "ledger"))).toThrow("is not a checkout");
  });

  it("drops a batch whose git dir, work tree or common dir is not the one locate named, whatever else it printed", async () => {
    const root = createRepo();
    const outer = createRepo();
    writeFileSync(join(root, "fresh.txt"), "new\n");
    const otherGitDir = join(outer, ".git");
    const refused = async (witness: string | Error) => {
      gitSpawn.reset();
      const { calls } = fakeGit({ diff: "A\0fresh.txt\0", witness });
      expect(await observeGitChangedFileChanges(request(["fresh.txt"]))).toBeUndefined();
      // A batch whose witness fails starts nothing else: the processes after it are pinned to a repository nobody confirmed.
      expect(calls).toHaveLength(1);
    };
    await refused(witnessText(otherGitDir, fake.root, otherGitDir));
    // Each line of the witness is its own condition: git dir, work tree (core.worktree), common dir.
    await refused(witnessText(fake.gitDir, root, fake.gitDir));
    await refused(witnessText(fake.gitDir, fake.root, otherGitDir));
    await refused(`${fake.gitDir}\n`);
    await refused("");
    await refused(new Error("exit 128"));
    gitSpawn.reset();
    fakeGit({ diff: "A\0fresh.txt\0" });
    expect((await observeGitChangedFileChanges(request(["fresh.txt"])))?.changes).toEqual([
      { path: "fresh.txt", status: "added" },
    ]);
  });

  it("treats paths literally, so a glob character never matches other files", async () => {
    const root = createRepo();
    writeFileSync(join(root, "a1.txt"), "a\n");
    const observed = await observeGitChangedFileChanges({ scope: scopeOf(root), paths: ["a*.txt"] });
    expect(observed?.changes).toEqual([]);
  });
});
