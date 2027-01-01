import { existsSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TOOL_CONTRACT_RESOURCE_URI } from "../../apps/mcp/src/agent-resources.js";
import { createWorkIntelligenceMcpServer } from "../../apps/mcp/src/server.js";
import { createApiHandler } from "../../apps/server/src/server.js";
import { LATEST_SCHEMA_VERSION, WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { gitSpawn, isHeadCall, isWitnessCall, subcommandOf, type GitSpawnCall } from "../helpers/git-spawn.js";
import { createMonorepo, git, PARENT_FOLDER, sameFolder, SUBPROJECTS, type Monorepo } from "../helpers/monorepo.js";
import { appendToRootSql } from "../helpers/project-rows.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

vi.mock("node:child_process", async (importOriginal) =>
  (await import("../helpers/git-spawn.js")).withGitSpawn(await importOriginal()),
);

/*
 * Projects that are folders of one repository (#706 A4), end to end: the grant is given through REST, the records are
 * made through MCP, and what is stored is read from the tables.
 *
 *   C = grant.checkoutRoot ?? ω      Git is read in C, standing in ω; every path stays relative to ω
 *   observable ⟺ tracked ∧ ω in C ∧ the witness says (D(C), C, S)
 *   stored     ⟺ observable ∧ C is the only checkout, or a linked one ∧ the project's row has not changed since
 *
 * The names M1 to M19 are those of the acceptance table (M10, M14, M17 and the refusals of M12 and M13 are in
 * tests/server/project-git-source.test.ts and tests/storage/git-checkout-root.test.ts, beside what they test).
 */

type Json = Record<string, any>;
type Row = { project_id: string; commit_sha: string | null; checkout: string | null; changes: Json[] };

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  gitSpawn.reset();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/**
 * A key no answer may hold, and the parent folder's path where it is not the path of a project in it. A start names the
 * checkout of a project that is one (`own`): its own folder.
 */
const LEAK = new RegExp(
  `git_?checkout_?root|"checkoutRoot(?!\\\\":\\\\"[^"]*own\\\\")|${PARENT_FOLDER}(?![\\\\/]+[A-Za-z])`,
  "i",
);

async function world(databasePath = ":memory:") {
  const mono: Monorepo = createMonorepo();
  cleanups.push(() => rmSync(mono.directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const store = new WorkIntelligenceStore(databasePath);
  cleanups.push(() => store.close());
  const db = (store as unknown as { db: DatabaseSync }).db;
  const server: Server = createServer(createApiHandler(store));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const { port } = server.address() as { port: number };

  const setGitSource = async (projectId: string, body: Json): Promise<void> => {
    const response = await fetch(`http://127.0.0.1:${port}/api/projects/${projectId}/git-source`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    expect(response.status, await response.text()).toBe(200);
  };
  const bind = (projectId: string, checkoutRoot: string | null) => setGitSource(projectId, { checkoutRoot });
  const add = (name: string, root = join(mono.top, name)): string => {
    const { id } = store.addProject(name, root);
    store.updateProject(id, { status: "tracked" });
    return id;
  };
  const row = (key: string): Row => {
    const found = db
      .prepare(
        "SELECT project_id, commit_sha, checkout, changed_file_changes_json AS changes FROM sessions WHERE idempotency_key = ?",
      )
      .get(key) as (Omit<Row, "changes"> & { changes: string }) | undefined;
    if (!found) throw new Error(`no record ${key}`);
    return { ...found, changes: JSON.parse(found.changes ?? "[]") as Json[] };
  };
  const facts = (key: string): string[] =>
    (
      db
        .prepare(
          `SELECT json_extract(e.details_json, '$.field') AS field FROM work_events e JOIN sessions s ON s.id = e.session_id
           WHERE s.idempotency_key = ? AND e.origin = 'server' ORDER BY field`,
        )
        .all(key) as Array<{ field: string }>
    ).map(({ field }) => field);

  /** One Agent: a server of its own, so what it remembers of a segment is its own. */
  const agent = async (on: WorkIntelligenceStore = store) => {
    const mcp = createWorkIntelligenceMcpServer(on, "9.9.9", LATEST_SCHEMA_VERSION);
    const client = new Client({ name: "monorepo-test", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([mcp.connect(serverTransport), client.connect(clientTransport)]);
    cleanups.push(() => client.close());
    const call = async (dispatcher: string, operation: string, args: Json) => {
      const result = await client.callTool({ name: dispatcher, arguments: { operation, arguments: args } });
      const text = (result.content as Array<{ text: string }>)[0]!.text;
      // Every answer of every test: neither the grant nor the folder it names.
      expect(JSON.stringify(result).replaceAll("\\\\", "\\")).not.toMatch(LEAK);
      return { isError: result.isError === true, body: (text.startsWith("{") ? JSON.parse(text) : { text }) as Json };
    };
    const finalize = async (projectRoot: string, key: string, extra: Json = {}): Promise<Json> => {
      const { isError, body } = await call("work_write_idempotent", "work_finalize_session", {
        projectRoot,
        idempotencyKey: key,
        title: `Record ${key}`,
        summary: `Summary ${key}.`,
        workSummary: { outcomes: ["Done."], scope: [], decisions: [], verification: [], nextSteps: [`Next ${key}`] },
        changedFiles: [],
        verification: { status: "passed" },
        ...extra,
      });
      expect(isError, JSON.stringify(body)).toBe(false);
      return body;
    };
    const start = (projectRoot: string, key: string, baseline: string[] = []) =>
      finalize(projectRoot, key, {
        summary: `Start ${key}.`,
        verification: { status: "in_progress" },
        changedFiles: [],
        ...(baseline.length > 0 ? { baselineChangedFiles: baseline } : {}),
      });
    const open = (projectRoot: string) => call("work_read", "work_get_context", { projectRoot });
    return { client, call, finalize, start, open };
  };

  const at = (folder: string) => join(mono.top, folder);
  const write = (path: string, text: string) => writeFileSync(join(mono.top, path), text);
  /** The three projects, registered and bound to the repository. */
  const bound = async () => {
    const ids = {} as Record<(typeof SUBPROJECTS)[number], string>;
    for (const folder of SUBPROJECTS) {
      ids[folder] = add(folder);
      await bind(ids[folder], mono.top);
    }
    return ids;
  };
  return { mono, store, db, setGitSource, bind, add, bound, row, facts, agent, at, write };
}

const UNOBSERVED = { commit_sha: null, checkout: null };

describe("one repository, three projects (M1–M3)", () => {
  it("each record holds the repository's HEAD and belongs to its own project, and no project reads another's", async () => {
    const { mono, bound, agent, row, at } = await world();
    const ids = await bound();
    const { finalize, call } = await agent();
    expect(mono.head).toMatch(/^[0-9a-f]{40}$/);
    for (const folder of SUBPROJECTS) {
      const receipt = await finalize(at(folder), folder);
      expect(receipt).toMatchObject({ outcome: "finalized", position: "main", session: { checkout: "main" } });
      expect(row(folder)).toMatchObject({ project_id: ids[folder], commit_sha: mono.head, checkout: "main" });
      const recorded = await call("work_write_idempotent", "work_record_knowledge", {
        projectRoot: at(folder),
        idempotencyKey: `knowledge-${folder}`,
        kind: "gotcha",
        title: `Orchard ladder ${folder}`,
        body: `Orchard ladder rule of ${folder}.`,
      });
      expect(recorded.isError, JSON.stringify(recorded.body)).toBe(false);
    }
    for (const folder of SUBPROJECTS) {
      const reads = [
        await call("work_read", "work_list_sessions", { projectRoot: at(folder) }),
        await call("work_read", "work_list_outstanding_items", { projectRoot: at(folder) }),
        await call("work_read", "work_search_knowledge", { projectRoot: at(folder), q: "Orchard ladder" }),
      ];
      for (const [index, { body }] of reads.entries()) {
        const text = JSON.stringify(body);
        expect(text, `${folder} ${index}`).toMatch(new RegExp(`(Record|Next|ladder) ${folder}\\b`));
        for (const other of SUBPROJECTS.filter((name) => name !== folder)) {
          expect(text).not.toMatch(new RegExp(`(Record|Next|ladder|of) ${other}\\b`));
        }
      }
    }
  });

  it("a change in one folder is the change of one project, though the three records hold the same HEAD", async () => {
    const { mono, bound, agent, row, at, write } = await world();
    await bound();
    write("DevTools/a.txt", "changed\n");
    const { finalize } = await agent();
    const observed: Json = {};
    for (const folder of SUBPROJECTS) {
      const receipt = await finalize(at(folder), folder, { changedFiles: ["a.txt"] });
      observed[folder] = receipt.counts?.serverObservedChanges ?? 0;
      expect(row(folder).commit_sha).toBe(mono.head);
    }
    expect(observed).toEqual({ DevTools: 1, Assistant: 0, DevDocs: 0 });
    expect(row("DevTools").changes).toEqual([{ path: "a.txt", status: "modified" }]);
  });

  it("changes inside and outside at once: a record gets the statuses of its own folder, and no path leads out of it", async () => {
    const { bound, agent, row, at, write } = await world();
    await bound();
    write("DevTools/a.txt", "changed\n");
    write("DevTools/new.txt", "new\n");
    rmSync(at("Assistant/a.txt"));
    write("DevToolsX/new.txt", "new\n");
    const { finalize, call } = await agent();
    await finalize(at("DevTools"), "inside", { changedFiles: ["a.txt", "new.txt"] });
    expect(row("inside").changes).toEqual([
      { path: "a.txt", status: "modified" },
      { path: "new.txt", status: "added" },
    ]);
    // The same name in the neighbour is the neighbour's file.
    await finalize(at("Assistant"), "neighbour", { changedFiles: ["a.txt"] });
    expect(row("neighbour").changes).toEqual([{ path: "a.txt", status: "deleted" }]);
    const outside = await call("work_write_idempotent", "work_finalize_session", {
      projectRoot: at("DevTools"),
      idempotencyKey: "outside",
      title: "Outside",
      summary: "Outside.",
      changedFiles: ["../Assistant/a.txt"],
      verification: { status: "passed" },
    });
    expect(outside.isError).toBe(true);
    expect(() => row("outside")).toThrow("no record");
  });
});

describe("renames across the edge of a project (M4–M7)", () => {
  it("inside is a rename, in is an addition, out is a deletion, and outside is nothing", async () => {
    const { mono, bound, agent, row, at } = await world();
    await bound();
    const text = (name: string) => `${name} line\n`.repeat(30);
    for (const path of ["DevTools/old", "DevTools/leave", "Assistant/come", "Assistant/o1"]) {
      writeFileSync(join(mono.top, `${path}.txt`), text(path));
    }
    git(mono.top, "add", "DevTools/old.txt", "DevTools/leave.txt", "Assistant");
    git(mono.top, "commit", "-q", "-m", "files to move");
    git(mono.top, "mv", "DevTools/old.txt", "DevTools/new.txt");
    git(mono.top, "mv", "DevTools/leave.txt", "Assistant/left.txt");
    git(mono.top, "mv", "Assistant/come.txt", "DevTools/came.txt");
    git(mono.top, "mv", "Assistant/o1.txt", "DevDocs/o2.txt");
    // Git itself calls each of the four a rename.
    const renames = git(mono.top, "diff", "HEAD", "-M", "--name-status").split("\n");
    expect(renames.map((line) => line.split("\t")[0])).toEqual(["R100", "R100", "R100", "R100"]);
    const { finalize } = await agent();
    await finalize(at("DevTools"), "DevTools", { changedFiles: ["old.txt", "new.txt", "leave.txt", "came.txt"] });
    expect(row("DevTools").changes).toEqual(
      expect.arrayContaining([
        { path: "new.txt", previousPath: "old.txt", status: "renamed" },
        { path: "came.txt", status: "added" },
        { path: "leave.txt", status: "deleted" },
      ]),
    );
    expect(row("DevTools").changes).toHaveLength(3);
    const stored = JSON.stringify(row("DevTools").changes);
    for (const name of ["left", "come", "o1", "o2", ".."]) expect(stored).not.toContain(name);
    const other = await finalize(at("DevTools"), "again", { changedFiles: ["a.txt"] });
    expect(other.counts?.serverObservedChanges).toBeUndefined();
  });
});

describe("no grant, or a grant that ended (M8, M9)", () => {
  it("no Git process runs for a folder of a repository the user did not grant", async () => {
    const { mono, add, bind, agent, row, facts, at, write } = await world();
    const { finalize, start, open } = await agent();
    write("Assistant/a.txt", "changed\n");
    const id = add("Assistant");
    gitSpawn.reset();
    await open(at("Assistant"));
    await start(at("Assistant"), "started", ["a.txt"]);
    const receipt = await finalize(at("Assistant"), "plain", { changedFiles: ["a.txt"] });
    expect(gitSpawn.calls).toEqual([]);
    expect(receipt).toMatchObject({ outcome: "finalized", position: "none" });
    expect(receipt.counts?.serverObservedChanges).toBeUndefined();
    expect(row("plain")).toMatchObject({ ...UNOBSERVED, changes: [] });
    expect(facts("started")).not.toContain("baselineFingerprint");
    // The same calls with the grant: the probe sees the processes.
    await bind(id, mono.top);
    gitSpawn.reset();
    await finalize(at("Assistant"), "granted", { changedFiles: ["a.txt"] });
    expect(gitSpawn.calls.length).toBeGreaterThan(0);
    expect(row("granted")).toMatchObject({ commit_sha: mono.head, checkout: "main" });
  });

  it("a record begun under a grant that ended is completed with nothing of the repository", async () => {
    const { mono, bound, bind, agent, row, facts, at, write } = await world();
    const ids = await bound();
    const first = await agent();
    await first.open(at("Assistant"));
    write("Assistant/a.txt", "before\n");
    await first.start(at("Assistant"), "key", ["a.txt"]);
    expect(facts("key")).toEqual(expect.arrayContaining(["baselineFingerprint", "segmentBase"]));
    git(mono.top, "commit", "-q", "-am", "work");
    await bind(ids.Assistant, null);
    gitSpawn.reset();
    // The Agent that remembers the start, and has a base in its memory too.
    const receipt = await first.finalize(at("Assistant"), "key", { changedFiles: ["a.txt"] });
    expect(gitSpawn.calls).toEqual([]);
    expect(receipt).toMatchObject({ outcome: "finalized", position: "none" });
    expect(row("key")).toMatchObject({ ...UNOBSERVED, changes: [] });
  });
});

describe("what stands in the folder of a project (M11–M13)", () => {
  it("a `.git` Git passes over does not hide the granted repository; one Git fails on does", async () => {
    const { mono, bound, agent, row, at } = await world();
    await bound();
    const { finalize } = await agent();
    // Empty (the fixture's), then with a HEAD that is no HEAD.
    expect(existsSync(at("DevTools/.git"))).toBe(true);
    await finalize(at("DevTools"), "empty");
    writeFileSync(at("DevTools/.git/HEAD"), "garbage\n");
    await finalize(at("DevTools"), "garbage");
    for (const key of ["empty", "garbage"]) expect(row(key)).toMatchObject({ commit_sha: mono.head, checkout: "main" });
    writeFileSync(at("DevDocs/.git"), "gitdir: /nowhere/at/all\n");
    expect(await finalize(at("DevDocs"), "broken")).toMatchObject({ gitOmitted: "unreadable" });
    expect(row("broken")).toMatchObject(UNOBSERVED);
  });

  it.skipIf(process.platform === "win32")(
    "a request by a link to a project's folder is the project's, with the facts of the checkout it was given",
    async () => {
      const { mono, add, bind, agent, row, at, write } = await world();
      const link = join(mono.directory, "link");
      symlinkSync(at("DevTools"), link, "dir");
      await bind(add("Tools", at("DevTools")), mono.top);
      const by = await agent();
      await by.open(link);
      write("DevTools/a.txt", "before\n");
      await by.finalize(link, "by-link", { changedFiles: ["a.txt"] });
      expect(row("by-link")).toMatchObject({ checkout: "main", commit_sha: git(mono.top, "rev-parse", "HEAD") });
      expect(row("by-link").changes).toEqual([{ path: "a.txt", status: "modified" }]);
    },
  );

  // A project registered through a Windows junction is not observed: Git does not resolve the folder it is started in.
  it.skipIf(process.platform === "win32")(
    "a project registered through a link is the folder the link names",
    async () => {
      const { mono, store, add, bind, agent, row, facts, at, write } = await world();
      const link = join(mono.directory, "link");
      symlinkSync(at("DevTools"), link, "dir");
      const id = add("Linked", link);
      await bind(id, mono.top);
      const first = await agent();
      await first.open(link);
      write("DevTools/a.txt", "before\n");
      await first.start(link, "key", ["a.txt"]);
      expect(facts("key")).toEqual(expect.arrayContaining(["baselineFingerprint", "segmentBase"]));
      git(mono.top, "commit", "-q", "-am", "work");
      // The same project, now registered by the folder's own path: the identity is that of the real folder.
      store.updateProjectLocation(id, at("DevTools"), true);
      await bind(id, mono.top);
      const second = await agent();
      await second.finalize(at("DevTools"), "key", { changedFiles: ["a.txt"] });
      expect(row("key").changes).toEqual([{ path: "a.txt", status: "modified" }]);
      expect(row("key").commit_sha).toBe(git(mono.top, "rev-parse", "HEAD"));
    },
  );

  it("a folder that became a repository of its own is no longer in the granted one, and a nested one says nothing", async () => {
    const { mono, bound, agent, row, at, write } = await world();
    await bound();
    const { finalize } = await agent();
    const nested = at("DevDocs/nested");
    mkdirSync(nested);
    git(nested, "init", "-q");
    writeFileSync(join(nested, "inner.txt"), "inner\n");
    write("DevDocs/a.txt", "changed\n");
    await finalize(at("DevDocs"), "around", { changedFiles: ["a.txt", "nested/inner.txt"] });
    expect(row("around")).toMatchObject({
      commit_sha: mono.head,
      changes: [{ path: "a.txt", status: "modified" }],
    });
    git(at("Assistant"), "init", "-q");
    write("Assistant/a.txt", "changed\n");
    const receipt = await finalize(at("Assistant"), "own", { changedFiles: ["a.txt"] });
    expect(receipt).toMatchObject({ gitOmitted: "unreadable" });
    expect(row("own")).toMatchObject({ ...UNOBSERVED, changes: [] });
  });
});

describe("what a start lends, and to whom (M15, M16)", () => {
  /** The start of the record `from`, event for event, under the record `to`. */
  const lend = (db: DatabaseSync, from: string, to: string) => {
    const { changes } = db
      .prepare(
        `UPDATE work_events SET details_json = (
           SELECT a.details_json FROM work_events a JOIN sessions s ON s.id = a.session_id
           WHERE s.idempotency_key = ? AND a.origin = 'server'
             AND json_extract(a.details_json, '$.field') = json_extract(work_events.details_json, '$.field'))
         WHERE origin = 'server' AND session_id = (SELECT id FROM sessions WHERE idempotency_key = ?)
           AND json_extract(details_json, '$.field') IN ('segmentBase', 'baselineFingerprint')`,
      )
      .run(from, to);
    expect(changes).toBe(2);
  };

  /** A start with a base and a fingerprint, then the change is committed: only the lent base still shows it. */
  async function begun() {
    const made = await world();
    const ids = await made.bound();
    const first = await made.agent();
    for (const folder of ["Assistant", "DevDocs"]) {
      await first.open(made.at(folder));
      made.write(`${folder}/a.txt`, "before\n");
      made.write(`${folder}/b.txt`, "before\n");
      await first.start(made.at(folder), folder, ["b.txt"]);
      expect(made.facts(folder)).toEqual(expect.arrayContaining(["baselineFingerprint", "segmentBase"]));
      made.write(`${folder}/b.txt`, "edited again\n");
      git(made.mono.top, "add", folder);
    }
    git(made.mono.top, "commit", "-q", "-m", "work");
    const complete = async (root: string, key: string) => {
      const second = await made.agent();
      const receipt = await second.finalize(root, key, {
        changedFiles: ["a.txt", "b.txt"],
        baselineChangedFiles: ["b.txt"],
        baselineReEditedFiles: ["b.txt"],
      });
      return {
        base: receipt.counts?.serverObservedChanges !== undefined,
        fingerprint: receipt.counts?.baselineReattributed !== undefined,
      };
    };
    return { ...made, ids, complete };
  }

  it("the same project in the same folder takes both; a neighbour that holds the same events takes neither", async () => {
    const { at, complete, mono, row } = await begun();
    expect(await complete(at("Assistant"), "Assistant")).toEqual({ base: true, fingerprint: true });
    expect(row("Assistant").commit_sha).toBe(git(mono.top, "rev-parse", "HEAD"));
    // The paths and the HEAD of the two starts are the same.
    const restarted = await begun();
    lend(restarted.db, "Assistant", "DevDocs");
    expect(await restarted.complete(restarted.at("DevDocs"), "DevDocs")).toEqual({ base: false, fingerprint: false });
  });

  it("another project registered at the place of the first takes neither", async () => {
    const { store, db, ids, mono, at, add, bind, agent, complete } = await begun();
    mkdirSync(at("Moved"));
    store.updateProjectLocation(ids.Assistant, at("Moved"), true);
    await bind(add("Successor", at("Assistant")), mono.top);
    const { open, start } = await agent();
    await open(at("Assistant"));
    writeFileSync(at("Assistant/b.txt"), "dirty\n");
    await start(at("Assistant"), "successor", ["b.txt"]);
    writeFileSync(at("Assistant/b.txt"), "edited again\n");
    lend(db, "Assistant", "successor");
    expect(await complete(at("Assistant"), "successor")).toEqual({ base: false, fingerprint: false });
  });

  it("the same project moved to another folder of the same repository takes neither", async () => {
    const { store, ids, mono, at, bind, complete } = await begun();
    mkdirSync(at("Moved"));
    for (const name of ["a.txt", "b.txt"]) writeFileSync(at(`Moved/${name}`), "before\n");
    git(mono.top, "add", "Moved");
    git(mono.top, "commit", "-q", "-m", "moved");
    store.updateProjectLocation(ids.Assistant, at("Moved"), true);
    await bind(ids.Assistant, mono.top);
    expect(await complete(at("Moved"), "Assistant")).toEqual({ base: false, fingerprint: false });
  });

  it("the same project at the same folder of another checkout takes neither", async () => {
    const { store, ids, mono, at, bind, complete, row } = await begun();
    const second = join(mono.directory, "second");
    git(mono.directory, "clone", "-q", mono.top, second);
    writeFileSync(join(second, "Assistant", "a.txt"), "other checkout\n");
    writeFileSync(join(second, "Assistant", "b.txt"), "other b\n");
    git(second, "commit", "-q", "-am", "work of the other checkout");
    expect(existsSync(at("Assistant/a.txt"))).toBe(true);
    const moved = join(second, "Assistant");
    store.updateProjectLocation(ids.Assistant, moved, true);
    await bind(ids.Assistant, second);
    expect(await complete(moved, "Assistant")).toEqual({ base: false, fingerprint: false });
    expect(row("Assistant").checkout).toBe("main");
  });
});

describe("what a start lends is bound to its database (M15)", () => {
  it("the same record read under another database identity takes neither", async () => {
    const directory = makeTemporaryDirectory("work-intelligence-identity-");
    cleanups.push(() => rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
    const databasePath = join(directory, "work.sqlite");
    const lent = async (change: boolean) => {
      const { mono, db, bound, agent, at, write } = await world(
        change ? databasePath : join(directory, "control.sqlite"),
      );
      await bound();
      const first = await agent();
      await first.open(at("Assistant"));
      write("Assistant/a.txt", "before\n");
      write("Assistant/b.txt", "before\n");
      await first.start(at("Assistant"), "key", ["b.txt"]);
      write("Assistant/b.txt", "edited again\n");
      git(mono.top, "add", "Assistant");
      git(mono.top, "commit", "-q", "-m", "work");
      let on: WorkIntelligenceStore | undefined;
      if (change) {
        // What a restore does: the file carries another identity, which a connection opened afterwards reads.
        expect(db.prepare("UPDATE change_revisions SET database_id = 'another-database'").run().changes).toBe(1);
        on = new WorkIntelligenceStore(databasePath);
        const opened = on;
        cleanups.push(() => opened.close());
      }
      const receipt = await (
        await agent(on)
      ).finalize(at("Assistant"), "key", {
        changedFiles: ["a.txt", "b.txt"],
        baselineChangedFiles: ["b.txt"],
        baselineReEditedFiles: ["b.txt"],
      });
      return {
        base: receipt.counts?.serverObservedChanges !== undefined,
        fingerprint: receipt.counts?.baselineReattributed !== undefined,
      };
    };
    expect(await lent(false)).toEqual({ base: true, fingerprint: true });
    expect(await lent(true)).toEqual({ base: false, fingerprint: false });
  });
});

describe("the project's row changes while Git runs (M18)", () => {
  const changes = {
    "the grant ends": "UPDATE projects SET git_checkout_root = NULL WHERE id = ?",
    "the project is paused": "UPDATE projects SET status = 'paused' WHERE id = ?",
    "the project moves": `${appendToRootSql("-moved")} WHERE id = ?`,
  };
  for (const [name, statement] of Object.entries(changes)) {
    // A grant that ends leaves the project tracked where it was: the record is written without what Git showed. A
    // project that is paused or moved while Git runs takes no write at all.
    const writes = name === "the grant ends";
    it(`${name}: ${writes ? "the record is written, with nothing Git showed" : "nothing is written"}`, async () => {
      const { mono, db, bound, agent, row, facts, at, write } = await world();
      const { Assistant: id, DevDocs: other } = await bound();
      const { finalize, start, open } = await agent();
      write("Assistant/a.txt", "changed\n");
      write("DevDocs/a.txt", "changed\n");
      /** The change comes with the last process of the call, HEAD's: after the gate, and before the write. */
      const during = (projectId: string) => {
        let changed = 0;
        gitSpawn.after = (call) => {
          if (!call.sync || !isHeadCall(call) || changed > 0) return;
          changed += Number(db.prepare(statement).run(projectId).changes);
        };
        return () => {
          gitSpawn.after = undefined;
          return changed;
        };
      };
      // Unchanged, the same calls store every fact.
      await open(at("Assistant"));
      await start(at("Assistant"), "control-start", ["a.txt"]);
      expect(facts("control-start")).toEqual(expect.arrayContaining(["baselineFingerprint", "segmentBase"]));
      const control = await finalize(at("Assistant"), "control", { changedFiles: ["a.txt"] });
      expect(control.counts?.serverObservedChanges).toBe(1);
      expect(row("control").commit_sha).toBe(mono.head);

      const completed = during(id);
      const receipt = await finalize(at("Assistant"), "late", { changedFiles: ["a.txt"] });
      expect(completed()).toBe(1);
      if (writes) {
        expect(receipt).toMatchObject({ outcome: "finalized", gitOmitted: "unreadable" });
        expect(receipt.counts?.serverObservedChanges).toBeUndefined();
        expect(row("late")).toMatchObject({ project_id: id, ...UNOBSERVED, changes: [] });
      } else {
        expect(receipt).toMatchObject({ outcome: "skipped" });
        expect(db.prepare("SELECT 1 FROM sessions WHERE idempotency_key = 'late'").get()).toBeUndefined();
      }

      await open(at("DevDocs"));
      const started = during(other);
      expect(await start(at("DevDocs"), "late-start", ["a.txt"])).toMatchObject({
        outcome: writes ? "finalized" : "skipped",
      });
      expect(started()).toBe(1);
      if (writes) {
        expect(facts("late-start").filter((field) => /Fingerprint|Base|Source/.test(field))).toEqual([]);
        expect(row("late-start")).toMatchObject(UNOBSERVED);
      } else {
        expect(db.prepare("SELECT 1 FROM sessions WHERE idempotency_key = 'late-start'").get()).toBeUndefined();
      }
    });
  }

  it("a start remembered from before the project's row changed is no base for the next record", async () => {
    const { mono, add, agent, row, setGitSource } = await world();
    const own = join(mono.directory, "own");
    git(mono.directory, "clone", "-q", mono.top, own);
    const id = add("Own", own);
    const { finalize, open } = await agent();
    const commitWork = (text: string) => {
      writeFileSync(join(own, "DevTools", "a.txt"), text);
      git(own, "commit", "-q", "-am", text.trim());
    };
    await open(own);
    commitWork("one\n");
    await finalize(own, "remembered", { changedFiles: ["DevTools/a.txt"] });
    expect(row("remembered").changes).toEqual([{ path: "DevTools/a.txt", status: "modified" }]);
    await open(own);
    commitWork("two\n");
    await setGitSource(id, { followWorktrees: true });
    await finalize(own, "forgotten", { changedFiles: ["DevTools/a.txt"] });
    expect(row("forgotten")).toMatchObject({ checkout: "main", changes: [] });
  });
});

describe("a grant and a remembered start belong to one project (M13, M18)", () => {
  it("a grant is not given to the project that took the folder while the witness ran", async () => {
    const { mono, store, db, add, at } = await world();
    const id = add("Assistant");
    mkdirSync(join(mono.directory, "away"));
    let successor = "";
    gitSpawn.after = (call) => {
      if (!isWitnessCall(call) || successor) return;
      store.updateProjectLocation(id, join(mono.directory, "away"), true);
      successor = add("Successor", at("Assistant"));
    };
    await expect(store.setProjectCheckoutRoot(id, mono.top)).rejects.toMatchObject({ code: "conflict" });
    expect(successor).not.toBe("");
    expect(db.prepare("SELECT COUNT(*) AS granted FROM projects WHERE git_checkout_root IS NOT NULL").get()).toEqual({
      granted: 0,
    });
  });

  it("a start remembered for a deleted project is no base for the one registered in its place", async () => {
    const lent = async (replaced: boolean) => {
      // A permanent deletion takes a backup first, which needs a database file.
      const directory = makeTemporaryDirectory("work-intelligence-deletion-");
      cleanups.push(() => rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
      const { mono, store, add, bind, agent, row, at, write } = await world(join(directory, "work.sqlite"));
      const first = add("Assistant");
      await bind(first, mono.top);
      const { finalize, open } = await agent();
      await open(at("Assistant"));
      write("Assistant/a.txt", "work\n");
      git(mono.top, "commit", "-q", "-am", "work");
      if (replaced) {
        expect(store.deleteProject(first, "Assistant").outcome).toBe("project_deleted");
        await bind(add("Assistant"), mono.top);
      }
      const receipt = await finalize(at("Assistant"), "after", { changedFiles: ["a.txt"] });
      expect(row("after").checkout).toBe("main");
      return receipt.counts?.serverObservedChanges ?? 0;
    };
    expect(await lent(false)).toBe(1);
    expect(await lent(true)).toBe(0);
  });
});

describe("the repository has another checkout (M19)", () => {
  it("nothing says which one the Agent works in, for each of the projects in it", async () => {
    const { mono, bound, agent, row, at, write } = await world();
    await bound();
    const linked = join(mono.directory, "linked");
    git(mono.top, "worktree", "add", "-q", "-b", "other", linked);
    const { finalize } = await agent();
    for (const folder of SUBPROJECTS) {
      write(`${folder}/a.txt`, "changed\n");
      const receipt = await finalize(at(folder), folder, { changedFiles: ["a.txt"] });
      expect(receipt).toMatchObject({ position: "main", gitOmitted: "multiple_worktrees" });
      expect(receipt.counts?.serverObservedChanges).toBeUndefined();
      expect(row(folder)).toMatchObject({ ...UNOBSERVED, changes: [] });
    }
    // The same folder in the other checkout is no registered project.
    expect(existsSync(join(linked, "DevTools", "a.txt"))).toBe(true);
    expect(await finalize(join(linked, "DevTools"), "elsewhere")).toMatchObject({ outcome: "skipped" });
  });

  it("a grant that names a linked worktree is read there, and says so", async () => {
    const { mono, add, bind, agent, row } = await world();
    const linked = join(mono.directory, "linked");
    git(mono.top, "worktree", "add", "-q", "-b", "other", linked);
    git(linked, "commit", "-q", "--allow-empty", "-m", "only here");
    const root = join(linked, "Assistant");
    await bind(add("Assistant", root), linked);
    const { finalize } = await agent();
    expect(await finalize(root, "key")).toMatchObject({ position: "linked", session: { checkout: "linked" } });
    expect(row("key")).toMatchObject({ commit_sha: git(linked, "rev-parse", "HEAD"), checkout: "linked:linked" });
    expect(row("key").commit_sha).not.toBe(mono.head);
  });
});

describe("each reader reads from its own side (the poisoned parent)", () => {
  it("paths, files and handoffs are the project's; HEAD, the index and the objects are the repository's", async () => {
    const { mono, store, db, bound, agent, row, at, write } = await world();
    const ids = await bound();
    const { finalize, start, open } = await agent();
    const handoff = (text: string) =>
      `# ${text}\n\nStatus: complete\nRecorded date: 2026-09-14\n\n## Summary\n${text} summary.\n`;
    // The parent holds a file and a handoff of the same names, in another state.
    writeFileSync(join(mono.top, "a.txt"), "parent, new\n");
    for (const [base, text] of [
      [mono.top, "Parent"],
      [at("Assistant"), "Child"],
    ] as const) {
      mkdirSync(join(base, ".openspec", "handoffs"), { recursive: true });
      writeFileSync(join(base, ".openspec", "handoffs", "same.md"), handoff(text));
    }
    writeFileSync(join(mono.top, ".openspec", "handoffs", "parent-only.md"), handoff("Parent only"));
    write("Assistant/a.txt", "child, changed\n");

    // The change status: modified in the project, untracked in the parent.
    await open(at("Assistant"));
    await finalize(at("Assistant"), "status", { changedFiles: ["a.txt"], git: { commitSha: mono.head.slice(0, 10) } });
    expect(row("status").changes).toEqual([{ path: "a.txt", status: "modified" }]);
    // HEAD, and the object an abbreviated id names.
    expect(row("status").commit_sha).toBe(mono.head);

    // The fingerprint: the index has the project's file, and not the parent's.
    await start(at("Assistant"), "print", ["a.txt"]);
    const { details } = db
      .prepare(
        `SELECT e.details_json AS details FROM work_events e JOIN sessions s ON s.id = e.session_id
         WHERE s.idempotency_key = 'print' AND json_extract(e.details_json, '$.field') = 'baselineFingerprint'`,
      )
      .get() as { details: string };
    const blob = git(mono.top, "rev-parse", "HEAD:Assistant/a.txt");
    expect((JSON.parse(details) as Json).paths).toEqual([
      { path: "a.txt", index: `100644 ${blob}`, worktree: expect.any(String) },
    ]);

    // The handoffs: the project's own, and the import that finalizes again stores under the project.
    const preview = store.previewHandoffImport({ projectRoot: at("Assistant") }) as Json;
    expect(preview.items.map((item: Json) => [item.sourcePath, item.title])).toEqual([
      [".openspec/handoffs/same.md", "Child"],
    ]);
    const imported = store.importHandoffs({
      projectRoot: at("Assistant"),
      sourcePaths: [".openspec/handoffs/same.md"],
    }) as Json;
    expect(imported.failures).toEqual([]);
    expect(imported.imported).toHaveLength(1);
    const { project_id } = db.prepare("SELECT project_id FROM sessions WHERE title = 'Child'").get() as Json;
    expect(project_id).toBe(ids.Assistant);
  });

  it("the tools neither take a grant nor name one", async () => {
    const { bound, agent } = await world();
    await bound();
    const { client } = await agent();
    const contract = await client.readResource({ uri: TOOL_CONTRACT_RESOURCE_URI });
    const listed = JSON.stringify([await client.listTools(), contract]);
    expect(listed).toContain("projectRoot");
    expect(listed).not.toMatch(/git_?checkout_?root|checkoutRoot|followWorktrees|git-source/i);
    expect(`"rootPath":"/x/${PARENT_FOLDER}"`).toMatch(LEAK);
    expect(`"rootPath":"/x/${PARENT_FOLDER}/DevTools"`).not.toMatch(LEAK);
  });

  it("Git stands in the project, pinned to the repository, and a finalize costs what it costs in a plain checkout", async () => {
    const { mono, bound, add, agent, at, write } = await world();
    await bound();
    const plain = join(mono.directory, "plain");
    git(mono.directory, "clone", "-q", mono.top, plain);
    add("Plain", plain);
    write("Assistant/a.txt", "changed\n");
    const { finalize } = await agent();
    gitSpawn.reset();
    await finalize(at("Assistant"), "folder", { changedFiles: ["a.txt"] });
    const folder = gitSpawn.calls.map(subcommandOf).sort();
    for (const call of gitSpawn.calls) {
      expect(sameFolder(call.args[6]!, at("Assistant")), `${subcommandOf(call)} ${call.args[6]}`).toBe(true);
      if (isWitnessCall(call)) continue;
      expect(call.args[8]!.startsWith("--work-tree=")).toBe(true);
      expect(sameFolder(call.args[8]!.slice("--work-tree=".length), mono.top), call.args[8]).toBe(true);
    }
    gitSpawn.reset();
    await finalize(plain, "plain", { changedFiles: ["Assistant/a.txt"] });
    expect(folder).toEqual(["diff", "ls-files", "witness", "witness"]);
    expect(gitSpawn.calls.map(subcommandOf).sort()).toEqual(folder);
  });
});

describe("what Git said is stored only under the row it was read under (M18, M-1 and M-2)", () => {
  const changes = {
    "the grant ends": "UPDATE projects SET git_checkout_root = NULL WHERE id = ?",
    "the project is paused": "UPDATE projects SET status = 'paused' WHERE id = ?",
    "the project moves": `${appendToRootSql("-moved")} WHERE id = ?`,
  };
  const BACKFILL = { completedAt: "2026-09-14T10:00:00.000Z" };
  const resolvesCommit = (call: GitSpawnCall) => subcommandOf(call) === "cat-file";
  const UNCONFIRMED = { outcome: "rejected", code: "commit_unresolvable", field: "git.commitSha" };

  /** Three projects bound, and two commits: `older` is not HEAD, so a claim of it differs from an observation. */
  async function twoCommits() {
    const made = await world();
    const ids = await made.bound();
    git(made.mono.top, "commit", "-q", "--allow-empty", "-m", "second");
    const head = git(made.mono.top, "rev-parse", "HEAD");
    const older = made.mono.head;
    expect(head).not.toBe(older);
    /** The change comes with the named process of the call: after the gate, and before the write. */
    const during = (projectId: string, statement: string, isNamed: (call: GitSpawnCall) => boolean) => {
      let changed = 0;
      gitSpawn.after = (call) => {
        if (!call.sync || !isNamed(call) || changed > 0) return;
        changed += Number(made.db.prepare(statement).run(projectId).changes);
      };
      return () => {
        gitSpawn.after = undefined;
        return changed;
      };
    };
    const stored = (key: string) =>
      made.db
        .prepare(
          `SELECT commit_sha, git_branch, checkout, updated_at, receipt_revision, verification_json AS verification
           FROM sessions WHERE idempotency_key = ?`,
        )
        .get(key) as Json | undefined;
    const { call, finalize, start } = await made.agent();
    const correct = async (sessionId: string, extra: Json) => {
      const { isError, body } = await call("work_write_overwrite", "work_update_session_metadata", {
        sessionId,
        ...extra,
      });
      expect(isError, JSON.stringify(body)).toBe(false);
      return body;
    };
    return { ...made, ids, head, older, during, stored, call, finalize, start, correct };
  }

  for (const [name, statement] of Object.entries(changes)) {
    for (const [shape, sent] of [
      ["a prefix", {}],
      ["a prefix and a branch", { branch: "main" }],
    ] as const) {
      it(`${name} while ${shape} is resolved: the call is refused and nothing is written`, async () => {
        const refused = name === "the grant ends" ? UNCONFIRMED : { outcome: "skipped" };
        const { ids, at, older, during, stored, finalize } = await twoCommits();
        const commit = { commitSha: older.slice(0, 8), ...sent };
        // Unchanged, the same call stores the whole id as a claim (a backfill is never observed).
        await finalize(at("Assistant"), "control", { ...BACKFILL, git: commit });
        expect(stored("control")).toMatchObject({ commit_sha: older, checkout: null });
        const changed = during(ids.Assistant, statement, resolvesCommit);
        const receipt = await finalize(at("Assistant"), "late", { git: commit });
        expect(changed()).toBe(1);
        expect(receipt).toMatchObject(refused);
        expect(stored("late")).toBeUndefined();
      });
    }
  }

  it("a complete id asks Git nothing, so it is kept as a claim whatever changes", async () => {
    const { ids, at, older, during, stored, finalize } = await twoCommits();
    const changed = during(ids.Assistant, changes["the grant ends"], isHeadCall);
    const receipt = await finalize(at("Assistant"), "full", { git: { commitSha: older } });
    expect(changed()).toBe(1);
    expect(receipt).toMatchObject({ outcome: "finalized" });
    expect(stored("full")).toMatchObject({ commit_sha: older, checkout: null });
  });

  it("a correction by prefix is refused when the grant ends while Git runs, and the record is untouched", async () => {
    const { ids, at, older, during, stored, finalize, correct } = await twoCommits();
    const {
      session: { id: sessionId },
    } = await finalize(at("Assistant"), "done", BACKFILL);
    const {
      session: { id: control },
    } = await finalize(at("Assistant"), "control", BACKFILL);
    await correct(control, { git: { commitSha: older.slice(0, 8) } });
    expect(stored("control")).toMatchObject({ commit_sha: older });
    const before = stored("done");
    expect(before).toMatchObject({ commit_sha: null });
    const changed = during(ids.Assistant, changes["the grant ends"], resolvesCommit);
    const answer = await correct(sessionId, {
      git: { commitSha: older.slice(0, 8) },
      verification: { status: "failed" },
    });
    expect(changed()).toBe(1);
    expect(answer).toMatchObject(UNCONFIRMED);
    expect(stored("done")).toEqual(before);
  });

  it("completing a start record takes no HEAD read under a row that changed, and no commit resolved under it", async () => {
    const { ids, mono, at, head, older, during, stored, start, correct, bind: rebind } = await twoCommits();
    const complete = { completedAtNow: true, verification: { status: "passed" } };
    const {
      session: { id: control },
    } = await start(at("Assistant"), "control");
    await correct(control, complete);
    expect(stored("control")).toMatchObject({ commit_sha: head, checkout: "main" });

    const {
      session: { id: late },
    } = await start(at("Assistant"), "late");
    const {
      session: { id: prefix },
    } = await start(at("Assistant"), "prefix");
    let changed = during(ids.Assistant, changes["the grant ends"], isHeadCall);
    const receipt = await correct(late, complete);
    expect(changed()).toBe(1);
    expect(receipt).toMatchObject({ gitOmitted: "unreadable" });
    expect(stored("late")).toMatchObject({ commit_sha: null, git_branch: null, checkout: null });

    await rebind(ids.Assistant, mono.top);
    const before = stored("prefix");
    changed = during(ids.Assistant, changes["the grant ends"], resolvesCommit);
    const refused = await correct(prefix, { ...complete, git: { commitSha: older.slice(0, 8) } });
    expect(changed()).toBe(1);
    expect(refused).toMatchObject(UNCONFIRMED);
    expect(stored("prefix")).toEqual(before);
    expect(JSON.parse(before!.verification as string)).toMatchObject({ status: "in_progress" });
  });

  it("a prefix of the commit the record holds is a repeat: no Git is asked, whatever the grant says", async () => {
    const { at, older, finalize, correct, stored } = await twoCommits();
    const {
      session: { id: sessionId },
    } = await finalize(at("Assistant"), "held", { ...BACKFILL, git: { commitSha: older } });
    gitSpawn.reset();
    const answer = await correct(sessionId, { git: { commitSha: older.slice(0, 8) } });
    expect(gitSpawn.calls).toEqual([]);
    expect(answer.outcome).not.toBe("rejected");
    expect(stored("held")).toMatchObject({ commit_sha: older });
  });
});

describe("sameFolder, the comparison of the folders Git is run in", () => {
  it("follows the file system: another case is one folder exactly when it says so, and two folders are never one", () => {
    const base = makeTemporaryDirectory("work-intelligence-same-folder-");
    try {
      const real = join(base, "Real");
      const other = join(base, "real");
      mkdirSync(real);
      mkdirSync(join(base, "Elsewhere"));

      expect(sameFolder(join(real, "."), real)).toBe(true);
      expect(sameFolder(join(base, "Elsewhere"), real)).toBe(false);
      expect(() => sameFolder(join(base, "Absent"), real)).toThrow();
      if (existsSync(other)) {
        expect(sameFolder(other, real)).toBe(true);
      } else {
        mkdirSync(other);
        expect(sameFolder(other, real)).toBe(false);
      }
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});
