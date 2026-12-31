import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FinalizeSessionInput, PolicyDecision, ProjectStatus } from "../../packages/core/src/index.js";
import { canonicalizeProjectRoot } from "../../packages/project-policy/src/index.js";
import { repositoryOf } from "../../packages/storage/src/checkout-location.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { buildProjections } from "../helpers/build-projections.js";

/*
 *   Member(c, G) ⟺ real(c) ∈ Verified(G)      Verified(G) = the entries of G that are proven checkouts of G
 *   Commit(s → p) ⟹ Decide(ω, F_txn) = Allowed(p) ∧ stamp(p) unchanged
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
    stdio: "ignore",
  });

type Private = {
  db: DatabaseSync;
  checkProjectRoot: (projectRoot: string) => PolicyDecision;
};

/**
 * A main checkout with a project that follows its worktrees, and one linked worktree. `renamed`: the project is
 * registered by another name of the folder (`alias` is a link to `base`), as a Windows 8.3 name (`RUNNER~1`) is one.
 */
function world({ renamed = false } = {}) {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), "work-intelligence-membership-")));
  cleanups.push(() => rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const main = join(base, "main");
  const worktree = join(base, "w");
  mkdirSync(main);
  git(main, "init", "-q", "-b", "main");
  git(main, "commit", "-q", "--allow-empty", "-m", "first");
  git(main, "worktree", "add", "-q", worktree);
  const store = new WorkIntelligenceStore(":memory:");
  cleanups.push(() => store.close());
  const inner = store as unknown as Private;
  const add = (name: string, root: string, follow: boolean, status: ProjectStatus = "tracked"): string => {
    const { id } = store.addProject(name, root);
    store.updateProject(id, { status });
    if (follow) inner.db.prepare("UPDATE projects SET follow_worktrees = 1 WHERE id = ?").run(id);
    return id;
  };
  /** A second project at a folder that has one, as versions before one folder was one project could add it. */
  const addTwice = (name: string, root: string, status: ProjectStatus = "tracked"): string => {
    const id = add(name, join(base, `absent-${name}`), false, status);
    inner.db.prepare("UPDATE projects SET root_path = ? WHERE id = ?").run(canonicalizeProjectRoot(root), id);
    return id;
  };
  const alias = join(base, "alias");
  symlinkSync(base, alias, "junction");
  const project = add("Main", renamed ? join(alias, "main") : main, true);
  const decide = (folder: string) => inner.checkProjectRoot(folder);
  /** A folder that is no checkout of the repository but whose `.git` is a link to the `.git` of one that is. */
  const forged = (name: string, target: string): string => {
    const folder = join(base, name);
    mkdirSync(folder);
    symlinkSync(target, join(folder, ".git"));
    return folder;
  };
  const count = (table: string): number =>
    Number((inner.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n);
  return { base, alias, main, worktree, store, inner, add, addTwice, project, decide, forged, count };
}

type World = ReturnType<typeof world>;

const request = (projectRoot: string): FinalizeSessionInput => ({
  projectRoot,
  idempotencyKey: "membership",
  title: "Session",
  summary: "Membership summary.",
  workSummary: {
    outcomes: [],
    scope: [],
    decisions: [{ text: "Keep one picker.", origin: "agent_autonomous" }],
    verification: [],
    nextSteps: [],
  },
  changedFiles: [],
  verification: { status: "not_run" },
});

/** Runs `change` right after the next decision the store takes: between a write's decision and its transaction. */
function afterDecision({ inner }: World, change: () => void): void {
  const decide = inner.checkProjectRoot;
  inner.checkProjectRoot = (projectRoot) => {
    const decision = decide.call(inner, projectRoot);
    inner.checkProjectRoot = decide;
    change();
    return decision;
  };
}

const unregistered = {
  allowed: false,
  projectStatus: "unregistered",
  reason: expect.stringContaining("not registered"),
};

describe("a member folder is a checkout the repository itself names", () => {
  it("takes a linked worktree into the project that follows", () => {
    const { worktree, project, decide } = world();
    expect(decide(worktree)).toMatchObject({ allowed: true, project: { id: project }, member: [expect.any(String)] });
  });

  it.skipIf(process.platform === "win32")("does not take a folder whose .git links to a worktree's .git", () => {
    const { worktree, decide, forged } = world();
    const decision = decide(forged("copy-of-w", join(worktree, ".git")));
    expect(decision).toMatchObject(unregistered);
    expect(decision.cause).toBeUndefined();
  });

  it("does not take a folder whose .git links to the main checkout's .git", () => {
    const { main, decide, forged } = world();
    const decision = decide(forged("copy-of-main", join(main, ".git")));
    expect(decision).toMatchObject(unregistered);
    expect(decision.cause).toBeUndefined();
  });

  it("takes no folder that another repository was made in where a removed worktree was", () => {
    const { base, main, worktree, project, inner, add, decide } = world();
    inner.db.prepare("UPDATE projects SET follow_worktrees = 0 WHERE id = ?").run(project);
    const second = join(base, "second");
    git(main, "worktree", "add", "-q", second);
    // Removed without a prune: the repository still lists the path.
    rmSync(worktree, { recursive: true, force: true });
    mkdirSync(worktree);
    git(worktree, "init", "-q", "-b", "main");
    git(worktree, "commit", "-q", "--allow-empty", "-m", "foreign");
    add("Foreign", worktree, true);

    expect(decide(second)).toMatchObject({ allowed: false, cause: "worktree_not_followed" });
  });

  it("tells no checkouts when the list of worktrees cannot be read", () => {
    const { main } = world();
    expect(repositoryOf(main)?.others).toHaveLength(1);
    rmSync(join(main, ".git", "worktrees"), { recursive: true, force: true });
    writeFileSync(join(main, ".git", "worktrees"), "not a folder\n");

    expect(repositoryOf(main)).toBeUndefined();
  });

  it("decides such a folder by its own registration when it has one", () => {
    const { main, decide, forged, add } = world();
    const folder = forged("registered-copy", join(main, ".git"));
    const own = add("Copy", folder, false);
    expect(decide(folder)).toMatchObject({ allowed: true, project: { id: own } });
    expect(decide(folder).member).toBeUndefined();
  });
});

describe("a project registered by another name of its folder is the project of its repository", () => {
  it("takes the worktree in, and a write from it", () => {
    const made = world({ renamed: true });
    const { main, worktree, project, decide, store, count } = made;
    expect(store.getProjectById(project)!.rootPath).not.toBe(canonicalizeProjectRoot(main));
    expect(decide(worktree)).toMatchObject({ allowed: true, project: { id: project } });
    expect(store.finalizeSession(request(worktree))).toMatchObject({ outcome: "finalized" });
    expect(count("sessions")).toBe(1);
  });

  it("writes nothing when the project stops following between the decision and the write", () => {
    const made = world({ renamed: true });
    const { inner, project, store, worktree, count } = made;
    afterDecision(made, () => inner.db.prepare("UPDATE projects SET follow_worktrees = 0 WHERE id = ?").run(project));
    expect(store.finalizeSession(request(worktree))).toMatchObject({ outcome: "skipped" });
    expect(count("sessions")).toBe(0);
  });

  it("counts beside one registered as the disk names it: two that follow are refused", () => {
    const { base, main, worktree, add, decide } = world({ renamed: true });
    const second = join(base, "second");
    git(main, "worktree", "add", "-q", second);
    add("Second", second, true);
    expect(decide(worktree)).toMatchObject({ allowed: false, cause: "ambiguous_checkout" });
  });

  it("says that the project does not follow, and names it", () => {
    const { worktree, project, inner, store, decide } = world({ renamed: true });
    inner.db.prepare("UPDATE projects SET follow_worktrees = 0 WHERE id = ?").run(project);
    expect(decide(worktree)).toMatchObject({ allowed: false, cause: "worktree_not_followed" });
    expect(store.matchingProjects(worktree).items.map(({ name }) => name)).toEqual(["Main"]);
  });

  it("is not taken for one whose folder is gone, or is another repository", () => {
    const { base, alias, main, worktree, project, add, decide } = world();
    add("Gone", join(alias, "gone"), true);
    mkdirSync(join(base, "other"));
    git(join(base, "other"), "init", "-q", "-b", "main");
    add("Other", join(alias, "other"), true);
    expect(decide(worktree)).toMatchObject({ allowed: true, project: { id: project } });
    expect(decide(worktree).member).toEqual([canonicalizeProjectRoot(main)]);
  });
});

describe("a folder is one project by every name it has", () => {
  /** A tracked project at `registered`, and another name of its folder; `plain` is a folder without Git. */
  const named = (from: "alias" | "disk", plain = false) => {
    const made = world();
    const { base, alias, project, store, add } = made;
    if (plain) mkdirSync(join(base, "plain"));
    const folder = plain ? "plain" : "main";
    const [root, other] = [
      join(from === "alias" ? alias : base, folder),
      join(from === "alias" ? base : alias, folder),
    ];
    if (!plain) store.updateProject(project, { status: "ignored" });
    if (!plain) made.inner.db.prepare("DELETE FROM projects WHERE id = ?").run(project);
    return { ...made, other, root, id: add("Named", root, false) };
  };

  it.each([
    ["registered by a link, asked by the disk's name", "alias", false],
    ["registered by the disk's name, asked by a link", "disk", false],
    ["registered by a link, asked by the disk's name, without Git", "alias", true],
    ["registered by the disk's name, asked by a link, without Git", "disk", true],
  ] as const)("%s", (_name, from, plain) => {
    const { other, root, id, decide, store, count } = named(from, plain);
    expect(decide(other)).toMatchObject({
      allowed: true,
      project: { id },
      canonicalRoot: canonicalizeProjectRoot(other),
      registeredAs: canonicalizeProjectRoot(root),
    });
    expect(decide(other).member).toBeUndefined();
    expect(store.getProjectStatus(other)).toMatchObject({ tracked: true, project: { id } });
    const file = join(other, "src", "ladder.ts");
    const done = store.finalizeSession({ ...request(other), changedFiles: [file] });
    expect(done).toMatchObject({ outcome: "finalized", session: { projectId: id, changedFiles: ["src/ladder.ts"] } });
    expect(done).not.toHaveProperty("attributed");
    // The same call by either name is one record.
    const again = { idempotencyKey: "again", title: "Again" };
    expect(store.finalizeSession({ ...request(other), ...again })).toMatchObject({ duplicate: false });
    expect(store.finalizeSession({ ...request(root), ...again })).toMatchObject({ duplicate: true });
    expect(count("sessions")).toBe(2);
    buildProjections(store);
    for (const path of [file, join(root, "src", "ladder.ts"), "src/ladder.ts"]) {
      expect(store.getFileHistory({ projectRoot: other, paths: [path] })).toMatchObject({
        files: [{ recent: { items: [{ title: "Session" }] } }],
      });
    }
  });

  it("the folder's own project comes before one of its repository that follows", () => {
    const { alias, worktree, add, decide } = world();
    const own = add("Own", join(alias, "w"), false);
    expect(decide(worktree)).toMatchObject({ allowed: true, project: { id: own } });
    expect(decide(worktree).member).toBeUndefined();
  });

  it.each(["paused", "ignored"] as const)("a %s project says so, and nothing is written", (status) => {
    const { other, id, store, decide, count } = named("alias");
    store.updateProject(id, { status });
    expect(decide(other)).toMatchObject({ allowed: false, projectStatus: status, project: { id } });
    expect(store.finalizeSession(request(other))).toMatchObject({ outcome: "skipped", projectStatus: status });
    expect(count("sessions")).toBe(0);
  });

  it("two projects at the folder by two other names are refused, and both are named", () => {
    const { base, main, other, addTwice, decide, store } = named("alias");
    symlinkSync(base, join(base, "alias2"), "junction");
    addTwice("Second", join(base, "alias2", "main"));
    expect(other).toBe(main);
    expect(decide(other)).toMatchObject({ allowed: false, cause: "ambiguous_checkout" });
    const matching = () => store.matchingProjects(other);
    expect(matching().items.map(({ name }) => name)).toEqual(expect.arrayContaining(["Named", "Second"]));
    expect(matching().total).toBe(2);
    // Six more below the folder: those of its own repository stand first, and each project counts once.
    for (let index = 0; index < 6; index += 1) {
      store.updateProject(store.addProject(`Below ${index}`, join(other, `p${index}`)).id, { status: "tracked" });
    }
    expect(
      matching()
        .items.slice(0, 2)
        .map(({ name }) => name),
    ).toEqual(expect.arrayContaining(["Named", "Second"]));
    expect([matching().items.length, matching().total]).toEqual([5, 8]);
  });

  it.each(["alias", "disk"] as const)(
    "adding it again by another name gives its project (registered by %s)",
    (from) => {
      const { other, id, store } = named(from);
      const before = store.listProjects();
      expect(store.addProject("Again", other)).toMatchObject({ id, name: "Named" });
      expect(store.listProjects()).toEqual(before);
    },
  );

  it("a folder added twice before keeps both projects: its text says which, else the tracked one", () => {
    const { base, alias, main, id, addTwice, store } = named("alias");
    const second = addTwice("Second", main, "paused");
    symlinkSync(base, join(base, "alias2"), "junction");
    const before = store.listProjects();
    const added = [main, join(alias, "main"), join(base, "alias2", "main")].map((root) =>
      store.addProject("New", root),
    );
    expect(added.map((project) => project.id)).toEqual([second, id, id]);
    expect(store.listProjects()).toEqual(before);
  });

  it("a folder of the same name elsewhere, and a folder that is gone, are added as projects of their own", () => {
    const { base, store } = world();
    for (const at of ["one", "two"]) mkdirSync(join(base, at, "orchard"), { recursive: true });
    const roots = [join(base, "one", "orchard"), join(base, "two", "orchard"), join(base, "gone"), join(base, "lost")];
    expect(new Set(roots.map((root) => store.addProject("Orchard", root).id)).size).toBe(4);
  });

  it("a folder of the same name elsewhere, and a root whose folder is gone, are not it", () => {
    const { base, add, decide } = world();
    for (const at of ["one", "two"]) mkdirSync(join(base, at, "orchard"), { recursive: true });
    add("One", join(base, "one", "orchard"), false);
    add("Gone", join(base, "gone"), false);
    for (const folder of [join(base, "two", "orchard"), join(base, "absent")]) {
      expect(decide(folder)).toMatchObject(unregistered);
      expect(decide(folder).registeredAs).toBeUndefined();
    }
  });

  it.each([
    ["the project is paused", (id, _other, { store }) => void store.updateProject(id, { status: "paused" })],
    [
      "the folder is registered as it is written",
      (_id, other, { addTwice }) => void addTwice("Late", other, "ignored"),
    ],
    [
      "the project is moved elsewhere",
      (id, _other, { inner }) => void inner.db.prepare("UPDATE projects SET root_path = '/else' WHERE id = ?").run(id),
    ],
  ] satisfies Array<[string, (id: string, other: string, made: World) => void]>)(
    "writes nothing when %s between the decision and the write",
    (_name, change) => {
      const made = named("alias");
      afterDecision(made, () => change(made.id, made.other, made));
      expect(made.store.finalizeSession(request(made.other))).toMatchObject({
        outcome: "skipped",
        cause: "project_changed",
      });
      expect(made.count("sessions")).toBe(0);
    },
  );

  it("a folder written as it is registered costs one read by its text: no root is listed and no name resolved", () => {
    const { main, store, decide } = world();
    const asked = vi.spyOn(store, "readRepositoryProjects");
    expect(decide(main)).toMatchObject({ allowed: true });
    expect(asked).not.toHaveBeenCalled();
  });
});

/** What a registry may become between a write's decision and its transaction. */
const CHANGES: Array<[string, (made: World) => void, arrange?: (made: World) => void]> = [
  ["the folder is registered as ignored", (w) => void w.add("W", w.worktree, false, "ignored")],
  ["the folder is registered as paused", (w) => void w.add("W", w.worktree, false, "paused")],
  ["the folder is registered as tracked", (w) => void w.add("W", w.worktree, false)],
  [
    "a second project of the repository follows",
    (w) => void w.add("Second", join(w.base, "second"), true),
    // The checkout is there when the write is decided: the second decision reads the checkouts the first one verified.
    (w) => git(w.main, "worktree", "add", "-q", join(w.base, "second")),
  ],
  [
    "the project stops following",
    (w) => void w.inner.db.prepare("UPDATE projects SET follow_worktrees = 0 WHERE id = ?").run(w.project),
  ],
];

/** The three shapes of a write for a member folder: finalize, the decision review and a `writeFor` caller. */
const WRITES: Array<[string, (made: World) => () => unknown, table: string]> = [
  ["finalize", (w) => () => w.store.finalizeSession(request(w.worktree)), "sessions"],
  [
    "a decision review",
    (w) => {
      const made = w.store.finalizeSession({ ...request(w.main), idempotencyKey: "reviewed" });
      if (made.outcome !== "finalized") throw new Error("Expected finalize");
      const listed = w.store.listSessionDecisions({ projectRoot: w.main });
      if (!("items" in listed)) throw new Error("Expected decisions");
      const decisionId = listed.items[0]!.id;
      return () => w.store.reviewSessionDecision({ projectRoot: w.worktree, decisionId, reviewStatus: "confirmed" });
    },
    "session_decisions WHERE review_status = 'confirmed'",
  ],
  [
    "a Knowledge record",
    (w) => () =>
      w.store.recordKnowledge(
        {
          projectRoot: w.worktree,
          idempotencyKey: "limit",
          kind: "gotcha",
          title: "Orchard ladder limit",
          body: "The orchard ladder holds one picker.",
        },
        "agent",
      ),
    "knowledge",
  ],
];

describe.each(WRITES)("%s from a member folder asks again inside its write", (_name, prepare, table) => {
  it("writes when nothing changed", () => {
    const made = world();
    const write = prepare(made);
    const before = made.count(table);
    expect(write()).not.toMatchObject({ outcome: "skipped" });
    expect(made.count(table)).toBe(before + 1);
  });

  it.each(CHANGES)("writes nothing when %s", (_change, change, arrange) => {
    const made = world();
    arrange?.(made);
    const write = prepare(made);
    const before = made.count(table);
    afterDecision(made, () => change(made));
    expect(write()).toMatchObject({ outcome: "skipped" });
    expect(made.count(table)).toBe(before);
  });
});
