import { createServer, type Server } from "node:http";
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProjectListRecord } from "../../packages/core/src/index.js";
import { canonicalizeProjectRoot } from "../../packages/project-policy/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { createApiHandler } from "../../apps/server/src/server.js";
import { gitSpawn, isWitnessCall } from "../helpers/git-spawn.js";
import { createMonorepo, git, PARENT_FOLDER, type Monorepo } from "../helpers/monorepo.js";

vi.mock("node:child_process", async (importOriginal) =>
  (await import("../helpers/git-spawn.js")).withGitSpawn(await importOriginal()),
);

/*
 * The two grants a user gives a project, through the one route that writes them (#706 A4 §2):
 *
 *   PATCH /api/projects/:projectId/git-source   { checkoutRoot: C | null }   or   { followWorktrees: 0 | 1 }
 *   C is stored ⟺ kind(C) ≠ ⊥ ∧ P strictly inside C ∧ Git, started in P, says it stands in C at P
 *
 * and what a response may carry of them: `gitSource` beside a project, and nothing anywhere else.
 */

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  gitSpawn.reset();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** The keys a project had in a REST answer before it had a Git source; `lastIngestedAt` and `repositoryUrl` when set. */
const PROJECT_KEYS = ["createdAt", "id", "name", "rootPath", "status", "updatedAt"];

type Answer = { status: number; body: ProjectListRecord & { code?: string } };

async function world(): Promise<{
  mono: Monorepo;
  store: WorkIntelligenceStore;
  databasePath: string;
  add(folder: string, status?: "tracked" | "paused"): string;
  list(): Promise<ProjectListRecord[]>;
  send(method: string, path: string, body?: unknown): Promise<Answer>;
  bind(projectId: string, body: unknown): Promise<Answer>;
}> {
  const mono = createMonorepo();
  cleanups.push(() => rmSync(mono.directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const databasePath = join(mono.directory, "work.sqlite");
  const store = new WorkIntelligenceStore(databasePath);
  cleanups.push(() => store.close());
  const server: Server = createServer(createApiHandler(store));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no address");
  const send = async (method: string, path: string, body?: unknown): Promise<Answer> => {
    const response = await fetch(`http://127.0.0.1:${address.port}${path}`, {
      method,
      headers: { "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: (await response.json()) as Answer["body"] };
  };
  return {
    mono,
    store,
    databasePath,
    add: (folder, status = "tracked") => {
      const project = store.addProject(folder, join(mono.top, folder));
      store.updateProject(project.id, { status });
      return project.id;
    },
    list: async () => (await send("GET", "/api/projects")).body as unknown as ProjectListRecord[],
    send,
    bind: (projectId, body) => send("PATCH", `/api/projects/${projectId}/git-source`, body),
  };
}

const grantOf = (databasePath: string, projectId: string) => {
  const db = new DatabaseSync(databasePath, { readOnly: true });
  try {
    return {
      ...(db
        .prepare("SELECT git_checkout_root AS checkoutRoot, follow_worktrees AS follow FROM projects WHERE id = ?")
        .get(projectId) as { checkoutRoot: string | null; follow: number }),
    };
  } finally {
    db.close();
  }
};
const NONE = { checkoutRoot: null, follow: 0 };

describe("PATCH /api/projects/:projectId/git-source { checkoutRoot }", () => {
  it("binds each folder of one repository to it, after one witness started in the project, and shows it beside the project", async () => {
    const { mono, databasePath, add, bind, list } = await world();
    const C = canonicalizeProjectRoot(mono.top);
    for (const folder of ["DevTools", "Assistant", "DevDocs"]) {
      const id = add(folder);
      expect((await list()).find((project) => project.id === id)?.gitSource).toEqual({
        state: "none",
        followWorktrees: false,
      });
      gitSpawn.reset();
      const bound = await bind(id, { checkoutRoot: mono.top });
      expect(bound.status).toBe(200);
      const gitSource = { state: "granted", checkoutRoot: C, subtree: folder, followWorktrees: false };
      expect(bound.body).toMatchObject({ id, gitSource });
      expect(gitSpawn.calls.map((call) => [isWitnessCall(call), call.sync])).toEqual([[true, false]]);
      gitSpawn.reset();
      expect((await list()).find((project) => project.id === id)?.gitSource).toEqual(gitSource);
      // The listing reads small files and asks Git nothing.
      expect(gitSpawn.calls).toEqual([]);
      expect(grantOf(databasePath, id)).toEqual({ checkoutRoot: C, follow: 0 });
    }
  });

  it("ends the grant with null, whether or not the folder is still there, and asks Git nothing", async () => {
    const { mono, databasePath, add, bind } = await world();
    const id = add("Assistant");
    await bind(id, { checkoutRoot: mono.top });
    expect(grantOf(databasePath, id).checkoutRoot).not.toBeNull();
    rmSync(join(mono.top, "Assistant"), { recursive: true });
    gitSpawn.reset();
    const ended = await bind(id, { checkoutRoot: null });
    expect(ended).toMatchObject({ status: 200, body: { gitSource: { state: "none", followWorktrees: false } } });
    expect(ended.body.gitSource).not.toHaveProperty("checkoutRoot");
    expect(gitSpawn.calls).toEqual([]);
    expect(grantOf(databasePath, id)).toEqual(NONE);
  });

  it("refuses a folder that is no checkout, one that does not hold the project, and the project itself (M14)", async () => {
    const { mono, databasePath, add, bind } = await world();
    const id = add("Assistant");
    const other = join(mono.directory, "other");
    const plain = join(mono.directory, "plain");
    mkdirSync(other);
    mkdirSync(plain);
    git(other, "init", "-q");
    const own = join(mono.top, "own");
    mkdirSync(own);
    git(own, "init", "-q");
    const ownId = add("own");
    for (const [project, checkoutRoot, code] of [
      [id, plain, "git_source_not_checkout"],
      [id, join(mono.directory, "absent"), "git_source_not_checkout"],
      [id, "relative/folder", "git_source_not_checkout"],
      [id, other, "git_source_not_containing"],
      [id, join(mono.top, "Assistant"), "git_source_not_checkout"],
      [ownId, own, "git_source_not_containing"],
    ] as const) {
      const refused = await bind(project, { checkoutRoot });
      expect({ checkoutRoot, status: refused.status, code: refused.body.code }).toEqual({
        checkoutRoot,
        status: 409,
        code,
      });
      expect(grantOf(databasePath, project)).toEqual(NONE);
    }
  });

  it("refuses a project whose name only starts like the granted folder's sibling, and one a link takes out of the checkout (M12)", async () => {
    const { mono, store, databasePath, add, bind } = await world();
    const outside = join(mono.directory, "outside");
    mkdirSync(outside);
    const linkOut = join(mono.top, "link-out");
    const linkIn = join(mono.directory, "link-in");
    symlinkSync(outside, linkOut, "junction");
    symlinkSync(join(mono.top, "DevTools"), linkIn, "junction");
    const out = store.addProject("Out", linkOut).id;
    expect(await bind(out, { checkoutRoot: mono.top })).toMatchObject({
      status: 409,
      body: { code: "git_source_not_containing" },
    });
    expect(grantOf(databasePath, out)).toEqual(NONE);
    // DevTools as the checkout does not hold DevToolsX: a folder is inside by its segments, not by the text of its path.
    rmSync(join(mono.top, "DevTools", ".git"), { recursive: true });
    git(join(mono.top, "DevTools"), "init", "-q");
    const sibling = add("DevToolsX");
    expect(await bind(sibling, { checkoutRoot: join(mono.top, "DevTools") })).toMatchObject({
      status: 409,
      body: { code: "git_source_not_containing" },
    });
  });

  it("refuses a project that is a repository of its own, or stands in one: Git says it is not in the checkout (M13)", async () => {
    const { mono, databasePath, add, bind } = await world();
    const id = add("Assistant");
    git(join(mono.top, "Assistant"), "init", "-q");
    gitSpawn.reset();
    const refused = await bind(id, { checkoutRoot: mono.top });
    expect(gitSpawn.calls.some(isWitnessCall)).toBe(true);
    expect(refused).toMatchObject({ status: 409, body: { code: "git_source_not_witnessed" } });
    expect(grantOf(databasePath, id)).toEqual(NONE);
    // A pointer file that leads nowhere: Git fails.
    const broken = add("DevDocs");
    writeFileSync(join(mono.top, "DevDocs", ".git"), "gitdir: /nowhere/at/all\n");
    expect(await bind(broken, { checkoutRoot: mono.top })).toMatchObject({
      status: 409,
      body: { code: "git_source_not_witnessed" },
    });
  });

  it("does not write a grant that was checked for another root: the project moved while Git ran", async () => {
    const { mono, store, databasePath, add, bind } = await world();
    const id = add("Assistant");
    gitSpawn.after = (call) => {
      if (isWitnessCall(call)) store.updateProjectLocation(id, join(mono.top, "DevDocs"), true);
    };
    expect(await bind(id, { checkoutRoot: mono.top })).toMatchObject({ status: 409, body: { code: "conflict" } });
    expect(store.getProjectById(id)?.rootPath).toBe(mono.root("DevDocs"));
    expect(grantOf(databasePath, id)).toEqual(NONE);
  });

  it("answers an unknown project with 404 and a body that is neither shape with 400", async () => {
    const { mono, databasePath, add, bind } = await world();
    const id = add("Assistant");
    expect(await bind("absent", { checkoutRoot: mono.top })).toMatchObject({
      status: 404,
      body: { code: "project_not_found" },
    });
    for (const body of [
      {},
      { checkoutRoot: "" },
      { checkoutRoot: mono.top, followWorktrees: false },
      { followWorktrees: 1 },
      { checkoutRoot: mono.top, extra: true },
    ]) {
      expect(await bind(id, body), JSON.stringify(body)).toMatchObject({
        status: 400,
        body: { code: "invalid_input" },
      });
    }
    expect(grantOf(databasePath, id)).toEqual(NONE);
  });
});

describe("PATCH /api/projects/:projectId/git-source { followWorktrees }", () => {
  it("is given only to a project that is its own checkout, and is ended by a change of the checkout or of the root", async () => {
    const { mono, store, databasePath, add, bind } = await world();
    const folder = join(mono.top, "own");
    mkdirSync(folder);
    git(folder, "init", "-q");
    const own = add("own");
    expect(await bind(own, { followWorktrees: true })).toMatchObject({
      status: 200,
      body: { gitSource: { state: "own", followWorktrees: true } },
    });
    expect(grantOf(databasePath, own)).toEqual({ checkoutRoot: null, follow: 1 });
    expect(await bind(own, { followWorktrees: false })).toMatchObject({
      status: 200,
      body: { gitSource: { state: "own", followWorktrees: false } },
    });

    const sub = add("Assistant");
    expect(await bind(sub, { followWorktrees: true })).toMatchObject({
      status: 409,
      body: { code: "follow_requires_own_checkout" },
    });
    await bind(sub, { checkoutRoot: mono.top });
    expect(await bind(sub, { followWorktrees: true })).toMatchObject({
      status: 409,
      body: { code: "follow_requires_own_checkout" },
    });
    expect(grantOf(databasePath, sub).follow).toBe(0);

    // M10: the root changes, both grants end, through the location route and by a raw statement.
    await bind(own, { followWorktrees: true });
    store.updateProjectLocation(own, join(mono.directory, "moved-own"), true);
    expect(grantOf(databasePath, own)).toEqual(NONE);
    store.updateProjectLocation(sub, join(mono.directory, "moved-sub"), true);
    expect(grantOf(databasePath, sub)).toEqual(NONE);
  });

  it("refuses a checkout that keeps its git dir elsewhere, and one whose work tree is elsewhere", async () => {
    const { mono, databasePath, add, bind } = await world();
    const separate = join(mono.top, "separate");
    mkdirSync(separate);
    git(separate, "init", "-q", `--separate-git-dir=${join(mono.directory, "elsewhere.git")}`);
    const pointed = join(mono.top, "pointed");
    mkdirSync(pointed);
    git(pointed, "init", "-q");
    git(pointed, "config", "core.worktree", mono.directory);
    for (const folder of ["separate", "pointed"]) {
      const id = add(folder);
      expect(await bind(id, { followWorktrees: true }), folder).toMatchObject({
        status: 409,
        body: { code: "follow_requires_own_checkout" },
      });
      expect(grantOf(databasePath, id)).toEqual(NONE);
    }
  });
});

describe("what a response carries of a grant", () => {
  it("a project in a REST answer has the keys it had, and `gitSource` only where it is asked for", async () => {
    const { mono, store, add, bind, list, send } = await world();
    const id = add("Assistant");
    const bound = await bind(id, { checkoutRoot: mono.top });
    // The probe finds something: the parent folder's name is in the one place it may be.
    expect(bound.body.gitSource.checkoutRoot?.toLowerCase()).toContain(PARENT_FOLDER);
    expect(Object.keys(bound.body).sort()).toEqual([...PROJECT_KEYS, "gitSource"].sort());
    const [listed] = await list();
    expect(Object.keys(listed!).sort()).toEqual([...PROJECT_KEYS, "folderStatus", "gitSource"].sort());
    const renamed = await send("PATCH", `/api/projects/${id}`, { name: "Assistant docs" });
    expect(Object.keys(renamed.body).sort()).toEqual(PROJECT_KEYS);
    for (const project of [store.getProjectById(id), store.getProjectByRootPath(mono.root("Assistant"))]) {
      expect(Object.keys(project!).filter((key) => !PROJECT_KEYS.includes(key))).toEqual(["lastIngestedAt"]);
      expect(project!.lastIngestedAt).toBeUndefined();
    }
  });

  it("nothing is read of the folder of a project that is not tracked, so it has no state", async () => {
    const { mono, add, bind, list } = await world();
    const id = add("Assistant", "paused");
    expect(await bind(id, { checkoutRoot: mono.top })).toMatchObject({ status: 200 });
    const [listed] = await list();
    expect(listed!.gitSource).toEqual({ checkoutRoot: canonicalizeProjectRoot(mono.top), followWorktrees: false });
  });

  it("a grant whose folder or checkout has gone is `invalid`, and still says which checkout it was", async () => {
    const { mono, add, bind, list } = await world();
    const id = add("Assistant");
    await bind(id, { checkoutRoot: mono.top });
    rmSync(join(mono.top, ".git"), { recursive: true, force: true });
    const [listed] = await list();
    expect(listed!.gitSource).toEqual({
      state: "invalid",
      checkoutRoot: canonicalizeProjectRoot(mono.top),
      followWorktrees: false,
    });
  });
});
