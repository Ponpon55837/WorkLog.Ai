import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { itemWeight, type WorkSessionRecord } from "../../packages/core/src/index.js";
import { SESSION_DIGESTS_PAGE_LIMIT } from "../../packages/schema/src/index.js";
import { toSessionDigest, toSessionDigests } from "../../packages/storage/src/digest.js";
import { agentReportFrameLength, agentSourceWeight } from "../../packages/storage/src/report-agent-view.js";
import { withReadProbe } from "../../packages/storage/src/query/read-probe.js";
import { CONNECTION_IDENTITY_SQL } from "../../packages/storage/src/data-revision-cache.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

// A Session list's project names (G1, G2). Across projects a page without a budget reads its rows, then the names of the
// projects on that page in one statement; a walk of P pages is exec = P + Σ[d_i > 0] + [P >= 2] (P page statements, a name
// statement for each page that holds a row, one read of the identity): 2P + [P >= 2] unless the list is empty. A budget's
// weight says whether it needs the names (the last two describes). One project the list asks for as tracked is read once,
// and its name is a constant of the list: a call is the project read plus the page, exec = 2P + [P >= 2] with the project
// read once per call. One project not asked for as tracked reads nothing before its page, so its name is read by need.
// The identity is read by the first read of the connection that needs it, a write's revision included (I_id), so what a
// walk reads of it is counted twice: in the walk's own window, and from the connection's open.

const stores: WorkIntelligenceStore[] = [];
const directories: string[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

type Statement = { sql: string; parameters: SQLInputValue[] };

/** Every statement `db` prepares, with the parameters of each execution. */
function record(db: DatabaseSync): Statement[] {
  const statements: Statement[] = [];
  const prepare = db.prepare.bind(db);
  db.prepare = (sql: string) => {
    const statement = prepare(sql);
    return new Proxy(statement, {
      get(target, key) {
        const value = Reflect.get(target, key) as unknown;
        if (key === "all" || key === "get" || key === "run" || key === "iterate")
          return (...parameters: SQLInputValue[]) => {
            statements.push({ sql, parameters });
            return (value as (...args: SQLInputValue[]) => unknown).apply(target, parameters);
          };
        return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
      },
    });
  };
  return statements;
}

const isIdentity = (statement: Statement) => statement.sql === CONNECTION_IDENTITY_SQL;
const isNames = (statement: Statement) => /^SELECT p\.id, p\.name FROM/.test(statement.sql);
const isProjectRead = (statement: Statement) => /^SELECT name, status FROM projects WHERE id = \?/.test(statement.sql);
const isPage = (statement: Statement) => !isIdentity(statement) && !isNames(statement) && !isProjectRead(statement);

/** What a list's statements were: page statements, name statements, project reads, identity reads. */
function kinds(statements: Statement[]) {
  return {
    pages: statements.filter(isPage).length,
    names: statements.filter(isNames).length,
    projectReads: statements.filter(isProjectRead).length,
    identity: statements.filter(isIdentity).length,
  };
}

/** The identity statements `db` has prepared since now: with the cache they are the connection's reads of it (I_id). */
function countIdentityReads(db: DatabaseSync): () => number {
  let reads = 0;
  const prepare = db.prepare.bind(db);
  db.prepare = (sql: string) => {
    if (sql === CONNECTION_IDENTITY_SQL) reads += 1;
    return prepare(sql);
  };
  return () => reads;
}

/** A new connection to the file of `directory`: nothing it has done yet needs the identity. */
function reopen(directory: string) {
  const store = new WorkIntelligenceStore(join(directory, "work-intelligence.sqlite"));
  stores.push(store);
  const sinceOpen = countIdentityReads(store.databaseHandle);
  return { store, db: store.databaseHandle, sinceOpen };
}

function fixture(counts: Record<string, number>, options: { paused?: boolean } = {}) {
  const directory = makeTemporaryDirectory("work-intelligence-session-names-");
  directories.push(directory);
  const store = new WorkIntelligenceStore(join(directory, "work-intelligence.sqlite"));
  stores.push(store);
  const sinceOpen = countIdentityReads(store.databaseHandle);
  let tick = 0;
  const projects = Object.entries(counts).map(([name, count]) => {
    const root = join(directory, name);
    mkdirSync(root);
    const project = store.addProject(name, root);
    store.updateProject(project.id, { status: "tracked" });
    for (let index = 0; index < count; index += 1) {
      tick += 1;
      const result = store.finalizeSession({
        projectRoot: root,
        idempotencyKey: `${name}-${index}`,
        title: `Session ${name} ${index} ${index % 2 === 0 ? "needle" : "straw"}`,
        summary: `Fictional summary ${name} ${index}.`,
        changedFiles: [],
        verification: { status: "passed" },
        completedAt: new Date(Date.UTC(2031, 0, 1, 0, tick)).toISOString(),
      } as never);
      if (result.outcome !== "finalized") throw new Error("Expected a finalized Session.");
    }
    if (options.paused) store.updateProject(project.id, { status: "paused" });
    return project;
  });
  return { store, projects, db: store.databaseHandle, directory, sinceOpen };
}

type CursorQuery = Parameters<WorkIntelligenceStore["listSessionsByCursor"]>[0];

/** The pages of a cursor walk, the names they carried and the statements they ran. */
function walk(store: WorkIntelligenceStore, db: DatabaseSync, query: CursorQuery, limit: number) {
  const statements = record(db);
  const names: Array<string | null> = [];
  let pages = 0;
  let cursor: string | undefined;
  do {
    const page = store.listSessionsByCursor(query, { limit, cursor });
    if (page.outcome !== "sessions") throw new Error("unexpected refusal");
    names.push(...page.items.map((item) => item.projectName ?? null));
    cursor = "nextCursor" in page.completeness ? page.completeness.nextCursor : undefined;
    pages += 1;
  } while (cursor !== undefined && pages < 50);
  return { pages, names, statements };
}

describe("a list across projects reads the names of the projects on a page in one statement", () => {
  // 1: N = 0
  it("an empty list is its page statement: no row, no name to read, no identity", () => {
    const { store, db } = fixture({ alpha: 0 });
    const { pages, statements } = walk(store, db, { trackedOnly: true }, 3);
    expect(pages).toBe(1);
    expect(kinds(statements)).toEqual({ pages: 1, names: 0, projectReads: 0, identity: 0 });
  });

  // 2: P = 1
  it("a list that ends on its first page is two statements, and its cursor reads no identity", () => {
    const { store, db } = fixture({ alpha: 2, beta: 1 });
    const { pages, names, statements } = walk(store, db, { trackedOnly: true }, 10);
    expect(pages).toBe(1);
    expect(kinds(statements)).toEqual({ pages: 1, names: 1, projectReads: 0, identity: 0 });
    expect(new Set(names)).toEqual(new Set(["alpha", "beta"]));
  });

  // 3: P pages, exec = P + Σ[d_i > 0] + [P >= 2] (every page holds a row here)
  it("P pages of rows are P page statements, P name statements and one identity read, however many projects a page holds", () => {
    // A connection whose first need of the identity is the walk: the walk reads it once, and that is the total.
    const { directory } = fixture({ alpha: 3, beta: 3, gamma: 2 });
    const { store, db, sinceOpen } = reopen(directory);
    const { pages, names, statements } = walk(store, db, { trackedOnly: true }, 3);
    expect(pages).toBe(3);
    expect(kinds(statements)).toEqual({ pages, names: pages, projectReads: 0, identity: 1 });
    expect(statements).toHaveLength(2 * pages + 1);
    expect(sinceOpen()).toBe(1);
    expect(names.filter((name) => name === "alpha")).toHaveLength(3);
    expect(names.filter((name) => name === "beta")).toHaveLength(3);
    expect(names.filter((name) => name === "gamma")).toHaveLength(2);
    // The same walk on the same connection checks the cursors without reading the identity again.
    const again = walk(store, db, { trackedOnly: true }, 3);
    expect(kinds(again.statements)).toEqual({ pages, names: pages, projectReads: 0, identity: 0 });
    expect(sinceOpen()).toBe(1);
  });

  it("a connection whose writes already needed the identity reads it 0 times in the walk and once in all", () => {
    // Each write returns the Session's writeRevision, which binds the identity: the writes filled it, the walk finds it.
    const { store, db, sinceOpen } = fixture({ alpha: 3, beta: 3, gamma: 2 });
    expect(sinceOpen()).toBe(1);
    const { pages, statements } = walk(store, db, { trackedOnly: true }, 3);
    expect(kinds(statements)).toEqual({ pages, names: pages, projectReads: 0, identity: 0 });
    expect(sinceOpen()).toBe(1);
  });

  // 4: the row's project is gone
  it("a Session whose project is gone is in no project's list, as in the total", () => {
    const { store, db, projects } = fixture({ alpha: 2 });
    db.exec("PRAGMA foreign_keys = OFF");
    db.exec(`DELETE FROM projects WHERE id = '${projects[0]!.id}'`);
    const statements = record(db);
    const page = store.listSessionsByCursor({}, { limit: 5 });
    if (page.outcome !== "sessions") throw new Error("unexpected refusal");
    expect(page.items.map((item) => item.projectName ?? null)).toEqual([]);
    expect(kinds(statements)).toEqual({ pages: 1, names: 0, projectReads: 0, identity: 0 });
  });

  // 6: the text search path
  it("a text search and a page by number read the names of their page's projects once", () => {
    const { store, db } = fixture({ alpha: 4, beta: 4 });
    const statements = record(db);
    const page = store.listSessionsByCursor({ trackedOnly: true, query: "needle" }, { limit: 10 });
    if (page.outcome !== "sessions") throw new Error("unexpected refusal");
    expect(new Set(page.items.map((item) => item.projectName))).toEqual(new Set(["alpha", "beta"]));
    expect(kinds(statements).names).toBe(1);
    const before = statements.length;
    const byPage = store.listSessionsPage({ trackedOnly: true, query: "needle", page: 1, pageSize: 10 });
    expect(byPage.items.map((item) => item.projectName).sort()).toEqual(["alpha", "alpha", "beta", "beta"]);
    expect(kinds(statements.slice(before)).names).toBe(1);
  });

  // 7: the look-ahead row, without a budget
  it("without a budget the look-ahead row's project is not read: only the projects of the page's own rows are", () => {
    const { store, db, projects } = fixture({ alpha: 2, beta: 2 });
    const statements = record(db);
    // Newest first: beta's two Sessions, then alpha's; a page of 2 holds beta only, and its look-ahead row is alpha's.
    const page = store.listSessionsByCursor({ trackedOnly: true }, { limit: 2 });
    if (page.outcome !== "sessions") throw new Error("unexpected refusal");
    expect(page.items.map((item) => item.projectName)).toEqual(["beta", "beta"]);
    const names = statements.filter(isNames);
    expect(names).toHaveLength(1);
    expect(JSON.parse(names[0]!.parameters[0] as string)).toEqual([projects[1]!.id]);
    // The page statement asks for limit + 1 rows.
    expect(statements.find(isPage)!.parameters.at(-1)).toBe(3);
  });

  // A weight that asks for the name reads each project once, when its first row is weighed. A page of k items that the
  // budget cut weighs k + 1 rows without `exact`, so the project of the row outside the page is read too (here the page of
  // 4 items is the whole list, and there is no row outside it).
  it("with a budget whose weight asks, each project's name is read once, when its first row is weighed (the project of the row outside the page too)", () => {
    const { store, db } = fixture({ alpha: 2, beta: 2 });
    const statements = record(db);
    const weighed: string[] = [];
    const page = store.listSessionsForAgent({
      limit: 10,
      budget: {
        capacity: 1_000_000,
        frame: () => 0,
        weigh: (session) => {
          weighed.push(session.projectName ?? "∅");
          return 1;
        },
      },
    });
    if (page.outcome !== "sessions") throw new Error("unexpected refusal");
    expect(weighed).toEqual(["beta", "beta", "alpha", "alpha"]);
    expect(kinds(statements).names).toBe(2);
    expect(page.items.map((item) => item.projectName)).toEqual(["beta", "beta", "alpha", "alpha"]);
  });

  // The merge seeks one key at a time and has no sorter.
  it("a cross-project page seeks each project's live Sessions and sorts no row", () => {
    const { store, db } = fixture({ alpha: 3, beta: 3 });
    const statements = record(db);
    const first = store.listSessionsByCursor({ trackedOnly: true }, { limit: 2 });
    if (first.outcome !== "sessions" || !("nextCursor" in first.completeness)) throw new Error("expected a cursor");
    store.listSessionsByCursor({ trackedOnly: true }, { limit: 2, cursor: first.completeness.nextCursor });
    const pages = statements.filter((s) => isPage(s) && s.sql.includes("idx_sessions_project_voided_completed"));
    expect(pages).toHaveLength(2);
    for (const { sql, parameters } of pages) {
      const plan = (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...parameters) as Array<{ detail: string }>)
        .map((row) => row.detail)
        .join("\n");
      expect(plan).toContain("idx_sessions_project_voided_completed");
      expect(plan).not.toContain("TEMP B-TREE");
    }
  });
});

describe("a list of one project reads the project once and shows its name as a constant of the list", () => {
  // 5a: tracked project, tracked only
  it("a tracked project: the project read and the page, no statement for names", () => {
    const { store, db, projects } = fixture({ alpha: 2, beta: 2 });
    const statements = record(db);
    const page = store.listSessionsByCursor({ projectId: projects[1]!.id, trackedOnly: true }, { limit: 5 });
    if (page.outcome !== "sessions") throw new Error("unexpected refusal");
    expect(page.items.map((item) => item.projectName)).toEqual(["beta", "beta"]);
    expect(kinds(statements)).toEqual({ pages: 1, names: 0, projectReads: 1, identity: 0 });
  });

  // 5b: paused project, tracked only
  it("a paused project asked for as tracked lists nothing: the project read and the page", () => {
    const { store, db, projects } = fixture({ alpha: 2 }, { paused: true });
    const statements = record(db);
    const page = store.listSessionsByCursor({ projectId: projects[0]!.id, trackedOnly: true }, { limit: 5 });
    if (page.outcome !== "sessions") throw new Error("unexpected refusal");
    expect(page.items).toEqual([]);
    expect(kinds(statements)).toEqual({ pages: 1, names: 0, projectReads: 1, identity: 0 });
  });

  // 5c: existing project, not asked for as tracked
  it("a project not asked for as tracked is read by need: one name statement for its rows, and a paused one still lists its Sessions", () => {
    const { store, db, projects } = fixture({ alpha: 2 }, { paused: true });
    const statements = record(db);
    const page = store.listSessionsByCursor({ projectId: projects[0]!.id }, { limit: 5 });
    if (page.outcome !== "sessions") throw new Error("unexpected refusal");
    expect(page.items.map((item) => item.projectName)).toEqual(["alpha", "alpha"]);
    expect(kinds(statements)).toEqual({ pages: 1, names: 1, projectReads: 0, identity: 0 });
    const numbered = record(db).length;
    expect(numbered).toBe(0);
    const before = statements.length;
    const byPage = store.listSessionsPage({ projectId: projects[0]!.id, page: 1, pageSize: 10 });
    expect(byPage.items.map((item) => item.projectName)).toEqual(["alpha", "alpha"]);
    expect(kinds(statements.slice(before))).toMatchObject({ names: 1, projectReads: 0 });
  });

  // 5d: a project that does not exist
  it("a project that does not exist: tracked only, the project read; otherwise one names statement for its rows (a null name)", () => {
    const { store, db, projects } = fixture({ alpha: 2 });
    db.exec("PRAGMA foreign_keys = OFF");
    db.exec(`DELETE FROM projects WHERE id = '${projects[0]!.id}'`);
    for (const trackedOnly of [undefined, true]) {
      const statements = record(db);
      const page = store.listSessionsByCursor({ projectId: projects[0]!.id, trackedOnly }, { limit: 5 });
      if (page.outcome !== "sessions") throw new Error("unexpected refusal");
      // Tracked only: a project that is gone is not tracked, so nothing. Not asked for as tracked: its rows, null names.
      expect(page.items.map((item) => item.projectName ?? null)).toEqual(trackedOnly ? [] : [null, null]);
      expect(kinds(statements.splice(0))).toEqual({
        pages: 1,
        names: trackedOnly ? 0 : 1,
        projectReads: trackedOnly ? 1 : 0,
        identity: 0,
      });
    }
  });

  // 5e: a list that does not ask for tracked projects reads no project before its page (round 8 red team, L1)
  it("a project not asked for as tracked reads nothing before its page: an empty page is its statements alone, a walk of its Session IDs is one statement", () => {
    const { store, db, projects } = fixture({ alpha: 0, beta: 3 });
    const statements = record(db);
    const page = store.listSessionsByCursor({ projectId: projects[0]!.id }, { limit: 5 });
    if (page.outcome !== "sessions") throw new Error("unexpected refusal");
    expect(page.items).toEqual([]);
    expect(kinds(statements.splice(0))).toEqual({ pages: 1, names: 0, projectReads: 0, identity: 0 });
    store.listSessionsPage({ projectId: projects[0]!.id, page: 1, pageSize: 10 });
    // The count and the page.
    expect(kinds(statements.splice(0))).toEqual({ pages: 2, names: 0, projectReads: 0, identity: 0 });
    const ids = store.walkSessionIds({ projectId: projects[1]!.id }, { limit: 10 });
    expect(ids.outcome === "session_ids" && ids.sessionIds).toHaveLength(3);
    expect(kinds(statements.splice(0))).toEqual({ pages: 1, names: 0, projectReads: 0, identity: 0 });
    // Asked for as tracked, the project read is the tracked check and is still made.
    store.walkSessionIds({ projectId: projects[1]!.id, trackedOnly: true }, { limit: 10 });
    expect(kinds(statements.splice(0))).toEqual({ pages: 1, names: 0, projectReads: 1, identity: 0 });
  });

  // P pages: the project is read once per call, the identity once per connection
  it("P pages of one tracked project are P page statements, P project reads and one identity read: exec = 2P + [P >= 2]", () => {
    const { projects, directory } = fixture({ alpha: 6 });
    const { store, db, sinceOpen } = reopen(directory);
    const { pages, statements } = walk(store, db, { projectId: projects[0]!.id, trackedOnly: true }, 2);
    expect(pages).toBe(3);
    expect(kinds(statements)).toEqual({ pages, names: 0, projectReads: pages, identity: 1 });
    expect(statements).toHaveLength(2 * pages + 1);
    expect(sinceOpen()).toBe(1);
  });

  it("the same walk on the connection that wrote the Sessions is 2P statements: its writes read the identity", () => {
    const { projects, store, db, sinceOpen } = fixture({ alpha: 6 });
    const { pages, statements } = walk(store, db, { projectId: projects[0]!.id, trackedOnly: true }, 2);
    expect(kinds(statements)).toEqual({ pages, names: 0, projectReads: pages, identity: 0 });
    expect(statements).toHaveLength(2 * pages);
    expect(sinceOpen()).toBe(1);
  });
});

// The names a list shows are the projects' names at the time its page was read, on every path and every scope, a project
// renamed between two pages included: after each page the project of its last row is renamed, and that project's rows
// are on a later page too (B has five Sessions, three to a page), so a name kept from an earlier call or page shows as a
// stale name. Each page is checked against the projects table the moment it was read.
describe("every list path shows the names the projects table holds when its page was read", () => {
  const scopes: Array<[string, (ids: Record<string, string>) => object]> = [
    ["all tracked", () => ({ trackedOnly: true })],
    ["all", () => ({})],
    ["A tracked", (ids) => ({ projectId: ids.A, trackedOnly: true })],
    ["A not asked for as tracked", (ids) => ({ projectId: ids.A })],
    ["C paused, tracked only", (ids) => ({ projectId: ids.C, trackedOnly: true })],
    ["C paused", (ids) => ({ projectId: ids.C })],
    ["a project row that is gone", () => ({ projectId: "gone-project" })],
    ["a project row that is gone, tracked only", () => ({ projectId: "gone-project", trackedOnly: true })],
    ["all, text search", () => ({ query: "needle" })],
    ["A tracked, text search", (ids) => ({ projectId: ids.A, trackedOnly: true, query: "needle" })],
  ];

  function world() {
    const { store, db, directory } = fixture({});
    const ids: Record<string, string> = {};
    const counts: Record<string, number> = { A: 7, B: 5, C: 3, D: 2 };
    let tick = 0;
    for (const key of Object.keys(counts)) {
      const root = join(directory, key);
      mkdirSync(root);
      const project = store.addProject(`P-${key}`, root);
      store.updateProject(project.id, { status: "tracked" });
      ids[key] = project.id;
      for (let index = 0; index < counts[key]!; index += 1) {
        tick += 1;
        const result = store.finalizeSession({
          projectRoot: root,
          idempotencyKey: `${key}-${index}`,
          title: `S ${key}${index} needle`,
          summary: "x",
          changedFiles: [],
          verification: { status: "passed" },
          completedAt: new Date(Date.UTC(2031, 0, 1, 0, tick)).toISOString(),
        } as never);
        if (result.outcome !== "finalized") throw new Error(result.outcome);
      }
    }
    store.updateProject(ids.C!, { status: "paused" });
    // D's project row is gone: a row a foreign key would have refused; the list must still answer.
    db.exec("PRAGMA foreign_keys = OFF");
    db.prepare("UPDATE sessions SET project_id = 'gone-project' WHERE project_id = ?").run(ids.D!);
    db.exec("PRAGMA foreign_keys = ON");
    return { store, db, ids };
  }

  type Listed = { projectId: string; projectName?: string | null };
  let renames = 0;
  /** Renames the project of the page's last row (a project row that is gone has nothing to rename). */
  const renameLast = (store: WorkIntelligenceStore, db: DatabaseSync, items: readonly Listed[]) => {
    const last = items.at(-1);
    if (!last || !db.prepare("SELECT 1 FROM projects WHERE id = ?").get(last.projectId)) return;
    renames += 1;
    store.updateProject(last.projectId, { name: `renamed-${renames}` });
  };
  const expected = (db: DatabaseSync, items: readonly Listed[]) =>
    items.map(
      (item) =>
        (db.prepare("SELECT name FROM projects WHERE id = ?").get(item.projectId) as { name: string } | undefined)
          ?.name ?? null,
    );

  for (const [label, scope] of scopes) {
    for (const mode of ["list", "page", "cursor"] as const) {
      it(`${label}, by ${mode}`, () => {
        const { store, db, ids } = world();
        const query = scope(ids) as Record<string, unknown>;
        let checked = 0;
        const check = (items: readonly Listed[]) => {
          expect(items.map((item) => item.projectName ?? null)).toEqual(expected(db, items));
          checked += items.length;
        };
        if (mode === "list") {
          check(store.listSessions({ ...query, limit: 50 } as never) as unknown as Listed[]);
        } else if (mode === "page") {
          for (let page = 1; page < 10; page += 1) {
            const result = store.listSessionsPage({ ...query, page, pageSize: 3 } as never);
            if (result.outcome !== "sessions") break;
            check(result.items as unknown as Listed[]);
            renameLast(store, db, result.items as unknown as Listed[]);
            if (!result.pageInfo.hasNext) break;
          }
        } else {
          let cursor: string | undefined;
          for (let page = 1; page < 10; page += 1) {
            const result = store.listSessionsByCursor(query as never, { cursor, limit: 3 });
            if (result.outcome !== "sessions") break;
            check(result.items as unknown as Listed[]);
            renameLast(store, db, result.items as unknown as Listed[]);
            cursor = "nextCursor" in result.completeness ? result.completeness.nextCursor : undefined;
            if (!cursor) break;
          }
        }
        // The scopes that can list a row are not empty, or the comparison above would prove nothing.
        const listsRows = !["C paused, tracked only", "a project row that is gone, tracked only"].includes(label);
        if (listsRows) expect(checked).toBeGreaterThan(0);
      });
    }
  }
});

type Repository = {
  listByCursor(
    options: object,
    request: { cursor?: string; limit?: number; budget?: object },
  ): {
    outcome: string;
    items: WorkSessionRecord[];
    completeness: { nextCursor?: string; reason?: string };
  };
};

type Spec = { project: number; open: number; openLength: number; summary: number; title?: string; files?: boolean };

const projectNames = {
  short: (project: number) => `Project-${"x".repeat((project * 7) % 23)}-${project}`,
  // A name that weighs about as much as the rest of a digest.
  long: (project: number) => `P${project}-${"名".repeat(60 + ((project * 53) % 90))}`,
};

/** `sessions` Sessions over `projects` projects, an open item on every 4th. */
const mixed = (projects: number, sessions: number): Spec[] =>
  Array.from({ length: sessions }, (_, index) => ({
    project: (index * 7) % projects,
    open: index % 4 === 0 ? 1 : 0,
    openLength: index % 50,
    summary: (index * 37) % 180,
    title: `S${index} ${"t".repeat(index % 13)}`,
  }));

/** `heavy` Sessions of project 0 with three long open items, then `light` of the others: the page by the lower bounds is far longer than the page. */
const heavyHead = (heavy: number, light: number, lightProjects: number): Spec[] => [
  ...Array.from({ length: heavy }, () => ({ project: 0, open: 3, openLength: 300, summary: 10 })),
  ...Array.from({ length: light }, (_, index) => ({
    project: 1 + (index % lightProjects),
    open: 0,
    openLength: 0,
    summary: 10,
  })),
];

/** The first spec is the newest Session: the list's first row. */
function world(projects: number, specs: readonly Spec[], nameOf: (project: number) => string = projectNames.short) {
  const { store, db, directory } = fixture({});
  const ids: string[] = [];
  const roots: string[] = [];
  for (let project = 0; project < projects; project += 1) {
    const root = join(directory, `p${project}`);
    mkdirSync(root);
    const added = store.addProject(nameOf(project), root);
    store.updateProject(added.id, { status: "tracked" });
    ids.push(added.id);
    roots.push(root);
  }
  const sessionIds: string[] = [];
  for (const [index, spec] of specs.entries()) {
    const result = store.finalizeSession({
      projectRoot: roots[spec.project]!,
      idempotencyKey: `k${index}`,
      title: spec.title ?? `S${index}`,
      summary: "x".repeat(spec.summary),
      // The open items come from workSummary.nextSteps, the only field finalize reads for them.
      workSummary: {
        outcomes: [],
        scope: [],
        decisions: [],
        verification: [],
        nextSteps: Array.from(
          { length: spec.open },
          (_, item) => `follow up ${index}.${item} ${"n".repeat(spec.openLength)}`,
        ),
      },
      changedFiles: spec.files ? [`src/f${index}.ts`] : [],
      verification: { status: "passed" },
      completedAt: new Date(Date.UTC(2031, 0, 1, 0, specs.length - index)).toISOString(),
    });
    if (result.outcome !== "finalized") throw new Error(result.outcome);
    sessionIds.push(result.session.id);
  }
  return { store, db, ids, sessionIds, repository: (store as unknown as { sessions: Repository }).sessions };
}

type World = ReturnType<typeof world>;

// A walk of the whole cross-project list, checked against the pages by definition, for the two weights the product passes
// (apps/mcp server.ts): `work_list_sessions` weighs a Session as its digest without open items, which holds the project's
// name, and `exact` weighs the page's digests with them; `work_get_report` weighs a source's preview, which holds no name.
// The rows weighed are W = r_1..r_m, m = min(k_L + 1, L, N) (`takePage`: k_L the page by the lower bounds, L the limit, N
// the rows left): the look-ahead row is weighed when the budget cut the page, read and not weighed when the limit did.
// A weight that asks for the name reads the projects of W, one statement each (d' = |proj(W) \ K0|, K0 the project the call
// names); one that does not reads the names of the page by the lower bounds in one statement (the page returned without
// `exact`). The lists here are read in key order. The list by commit sorts the matches left after the cursor before its
// page, so its statement's rows are those matches (N_i for page i), not m; none of these bounds is for it (card G-commit).
describe("a page cut by a budget reads the names its weight asks for, or one statement for the page", () => {
  /** The weight of `work_list_sessions` before its open items are read: the digest, which holds the project's name. */
  const weighLower = (session: WorkSessionRecord) => itemWeight(toSessionDigest(session, []));
  /** The weight of a report source's preview: no project name in it. */
  const weighPreview = (session: Omit<WorkSessionRecord, "projectName">) =>
    itemWeight({ id: session.id, title: session.title, summary: session.summary });

  /** The whole list in display order, with its names, read without a budget. */
  function everything(repository: Repository, options: object): WorkSessionRecord[] {
    const all: WorkSessionRecord[] = [];
    for (let cursor: string | undefined, first = true; first || cursor !== undefined; first = false) {
      const page = repository.listByCursor(options, { cursor, limit: 100 });
      all.push(...page.items);
      cursor = page.completeness.nextCursor;
    }
    return all;
  }

  /** The longest prefix at `at` that the weights hold to the capacity and the limit (k = max{ j <= L : e_1 + ... + e_j <= C }, at least 1). */
  function prefixLength(weights: readonly number[], at: number, capacity: number, limit: number): number {
    let used = 0;
    let k = 0;
    while (at + k < weights.length && k < limit && (k === 0 || used + weights[at + k]! <= capacity)) {
      used += weights[at + k]!;
      k += 1;
    }
    return k;
  }

  type Shape = {
    capacity: number;
    /** `exact` weighs the page by the lower bounds again with its open items, as the MCP does. */
    exact: boolean;
    /** The weight holds the project's name and asks for it (`work_list_sessions`), or holds none (a report's preview). */
    asks: boolean;
    limit?: number;
    /** "unit": every lower bound is 1 and an open item makes the exact weight 1000 more, so the limit and `exact` are what cut a page. */
    weight?: "digest" | "unit";
    maxPages?: number;
  };

  /** One page of a walk: the sizes the formulas use, and what the page read. */
  type PageStats = {
    k: number;
    kL: number;
    m: number;
    d: number;
    nameStatements: number;
    nameRows: number;
    sessionRows: number;
  };

  function walk(context: World, options: object, shape: Shape): { pages: PageStats[]; texts: string[] } {
    const { store, db, repository, sessionIds } = context;
    const { capacity, exact, asks, weight = "digest", maxPages } = shape;
    const limit = shape.limit ?? SESSION_DIGESTS_PAGE_LIMIT;
    const L = Math.min(limit, SESSION_DIGESTS_PAGE_LIMIT);
    const all = everything(repository, options);
    const projectsInList = new Set(all.map((session) => session.projectId)).size;
    const live = new Set((db.prepare("SELECT id FROM projects").all() as Array<{ id: string }>).map((row) => row.id));
    // K0: the project a call names has its name before the first row is weighed.
    const known = new Set<string>("projectId" in options ? [(options as { projectId: string }).projectId] : []);
    // The open items are read once, before the walk, so the probe holds the Session side only.
    const pending = store.pendingOutstandingItemsForSessions(sessionIds);
    const exactOf = (sessions: readonly WorkSessionRecord[]): number[] =>
      toSessionDigests(sessions, pending).map((digest) =>
        weight === "unit" ? 1 + digest.openItems.length * 1000 : itemWeight(digest),
      );
    const lowerWeights = all.map((session) =>
      weight === "unit" ? 1 : asks ? weighLower(session) : weighPreview(session),
    );
    const exactWeights = exact ? exactOf(all) : lowerWeights;
    const stats: PageStats[] = [];
    const texts: string[] = [];
    let at = 0;
    let cursor: string | undefined;
    do {
      const weighed: string[] = [];
      const { value: page, totals } = withReadProbe(db, () =>
        repository.listByCursor(options, {
          cursor,
          limit,
          budget: {
            capacity,
            frame: () => 0,
            weigh: (session: Omit<WorkSessionRecord, "projectName">, projectName: () => string | undefined) => {
              weighed.push(session.id);
              const name = asks ? projectName() : undefined;
              if (weight === "unit") return 1;
              return asks ? weighLower({ ...session, projectName: name }) : weighPreview(session);
            },
            ...(exact ? { exact: exactOf } : {}),
          },
        }),
      );
      if (page.outcome !== "sessions") throw new Error(page.outcome);
      const N = all.length - at;
      const kL = prefixLength(lowerWeights, at, capacity, L);
      const m = Math.min(kL + 1, L, N);
      const k = page.items.length;
      // One: the rows weighed are W = r_1..r_m, and the page is the page by definition.
      expect(weighed).toEqual(all.slice(at, at + m).map((session) => session.id));
      expect(k).toBe(Math.min(kL, prefixLength(exactWeights, at, capacity, L)));
      expect(JSON.stringify(page.items)).toBe(JSON.stringify(all.slice(at, at + k)));
      // Two: what each kind of statement did. A statement that is not the identity, a name or the project read is the page's.
      const by = {
        main: { executions: 0, rows: 0 },
        names: { executions: 0, rows: 0 },
        identity: { executions: 0, rows: 0 },
        projectRead: { executions: 0, rows: 0 },
        // A filter that tests rows reads its projects and their keys apart from the rows (`testedInOrder`).
        merge: { executions: 0, rows: 0 },
        // How many of the filter have a searched text nobody can read: one count, with the first page.
        unread: { executions: 0, rows: 0 },
      };
      for (const [sql, total] of totals.bySql) {
        const kind =
          sql === CONNECTION_IDENTITY_SQL
            ? "identity"
            : /^SELECT p\.id, p\.name FROM/.test(sql)
              ? "names"
              : /^SELECT name, status FROM projects WHERE id = \?/.test(sql)
                ? "projectRead"
                : /^SELECT (tracked\.value AS id|part\.key AS part)/.test(sql)
                  ? "merge"
                  : /^SELECT COUNT\(\*\) AS count FROM/.test(sql)
                    ? "unread"
                    : "main";
        by[kind].executions += total.executions;
        by[kind].rows += total.rows;
      }
      // A weight that asks reads the projects of W; one that does not reads one statement, for the projects of the page by
      // the lower bounds (the page returned when there is no `exact`).
      const named = asks ? all.slice(at, at + m) : all.slice(at, at + (exact ? kL : k));
      const projects = new Set(named.map((session) => session.projectId).filter((id) => !known.has(id)));
      expect(by.names.executions).toBe(asks ? projects.size : Math.min(projects.size, 1));
      // A project that is gone is asked for and returns no row.
      expect(by.names.rows).toBe([...projects].filter((id) => live.has(id)).length);
      // One statement reads a page by its keys. A filter that tests rows tests them a round at a time, each round after
      // a read of keys at most.
      const tested = (options as { query?: string }).query !== undefined;
      if (tested) expect(by.main.executions).toBeLessThanOrEqual(by.merge.executions);
      else expect([by.main.executions, by.merge.executions]).toEqual([1, 0]);
      expect(by.unread.executions).toBe(tested && cursor === undefined ? 1 : 0);
      expect(by.main.rows).toBe(m + (kL === L && L < N ? 1 : 0));
      expect(by.projectRead.executions).toBe(known.size);
      expect(totals.executions).toBe(Object.values(by).reduce((sum, { executions }) => sum + executions, 0));
      expect(totals.rows).toBe(Object.values(by).reduce((sum, { rows }) => sum + rows, 0));
      // Three: the bounds that need no model, from the parameters only.
      expect(by.names.executions).toBeLessThanOrEqual(asks ? Math.min(L, projectsInList) : 1);
      expect(by.main.rows).toBeLessThanOrEqual(L + 1);
      expect(by.main.rows + by.names.rows).toBeLessThanOrEqual(2 * L + 1);
      // The name shown is the name the projects table holds.
      for (const item of page.items) {
        const row = db.prepare("SELECT name FROM projects WHERE id = ?").get(item.projectId) as
          { name: string } | undefined;
        expect(item.projectName ?? null).toBe(row?.name ?? null);
      }
      stats.push({
        k,
        kL,
        m,
        d: new Set(page.items.map((item) => item.projectId)).size,
        nameStatements: by.names.executions,
        nameRows: by.names.rows,
        sessionRows: by.main.rows + by.names.rows,
      });
      texts.push(JSON.stringify(page.items));
      at += k;
      cursor = page.completeness.nextCursor;
    } while (cursor !== undefined && stats.length < (maxPages ?? 300));
    if (maxPages === undefined) expect(at).toBe(all.length);
    return { pages: stats, texts };
  }

  for (const [kind, nameOf] of Object.entries(projectNames))
    for (const capacity of [900, 3000, 24000])
      for (const exact of [false, true])
        for (const asks of [true, false])
          it(`across projects, ${kind} names, capacity ${capacity}, exact ${exact}, the weight ${asks ? "asks" : "does not ask"} for the name`, () => {
            walk(world(10, mixed(10, 60), nameOf), { trackedOnly: true }, { capacity, exact, asks });
          });

  it("the limit of 50 the lists default to is cut by the same rows as the limit of the MCP", () => {
    for (const asks of [true, false])
      walk(world(10, mixed(10, 60)), { trackedOnly: true }, { capacity: 24000, exact: true, asks, limit: 50 });
  });

  // Storage only: the MCP lists tracked projects, so a project that is gone cannot reach a list through it.
  it("an empty name and a project that is gone are weighed and read like any other", () => {
    const context = world(6, mixed(6, 48), projectNames.long);
    context.db.exec("PRAGMA foreign_keys = OFF");
    context.db.prepare("UPDATE projects SET name = '' WHERE id = ?").run(context.ids[0]!);
    context.db.prepare("DELETE FROM projects WHERE id = ?").run(context.ids[1]!);
    for (const capacity of [400, 900, 3000])
      for (const exact of [false, true]) for (const asks of [true, false]) walk(context, {}, { capacity, exact, asks });
  });

  it("the limit cuts before the budget: the look-ahead row is not weighed, its project is not read", () => {
    for (const exact of [false, true])
      for (const asks of [true, false])
        walk(world(10, mixed(10, 30)), { trackedOnly: true }, { capacity: 24000, exact, asks, limit: 3 });
  });

  it("a text search across projects reads the names of the rows it weighed", () => {
    const specs = mixed(12, 120).map((spec, index) => ({
      ...spec,
      title: index % 2 === 0 ? `needle ${index}` : `straw ${index}`,
    }));
    for (const asks of [true, false])
      walk(world(12, specs), { trackedOnly: true, query: "needle" }, { capacity: 6000, exact: true, asks });
  });

  it("one project by its id is read once a page and shows no name statement, whether or not the weight asks", () => {
    const context = world(2, mixed(2, 120));
    for (const asks of [true, false])
      for (const exact of [false, true])
        walk(context, { projectId: context.ids[0], trackedOnly: true }, { capacity: 3000, exact, asks });
  });

  // The page by the lower bounds is far longer than the page returned: W holds what no page of k items would, so a bound
  // that counts the page's items (d' <= d + 1, 2k + 2) is red here and the bounds of W are not.
  it("a heavy head: the rows weighed and the names read follow W, not the page returned", () => {
    for (const projects of [3, 10]) {
      const light = heavyHead(40, 160, projects - 1);
      walk(world(projects, light), { trackedOnly: true }, { capacity: 24000, exact: true, asks: true });
    }
    const { pages } = walk(
      world(81, heavyHead(40, 160, 80)),
      { trackedOnly: true },
      { capacity: 24000, exact: true, asks: true },
    );
    // The fixture tells W from the page: a page that read one name statement for each project of its items plus one, or
    // two rows for each item, would be red here.
    expect(pages.some((page) => page.nameStatements > page.d + 1)).toBe(true);
    expect(pages.some((page) => page.sessionRows > 2 * page.k + 2)).toBe(true);
    // The same list with a weight that holds no name: one name statement a page whatever W.
    for (const exact of [false, true])
      walk(world(81, heavyHead(40, 160, 80)), { trackedOnly: true }, { capacity: 24000, exact, asks: false });
  });

  // With unit weights W reaches its largest: the limit L, over L different projects. L is what a page weighs at most, so
  // these are the only places the bounds of the parameters (min(L, projects), L + 1, 2L + 1) are reached; a default
  // work_list_sessions page is cut by its budget well before L rows (storage layer).
  describe("with unit weights, at the storage layer, the rows weighed reach the limit", () => {
    const L = SESSION_DIGESTS_PAGE_LIMIT;
    // L + 2 projects, two Sessions each: the look-ahead row has a project of its own at any L (L follows the lightest digest).
    const PROJECTS = L + 2;
    const specs: Spec[] = Array.from({ length: 2 * PROJECTS }, (_, index) => ({
      project: index % PROJECTS,
      open: index === 0 ? 1 : 0,
      openLength: 5,
      summary: 1,
    }));
    const unit = { weight: "unit", asks: true, maxPages: 1 } as const;

    it("the budget holds L - 1 rows: the look-ahead row is the L-th weighed", () => {
      const [first] = walk(
        world(PROJECTS, specs),
        { trackedOnly: true },
        { ...unit, capacity: L - 1, exact: false },
      ).pages;
      expect(first).toMatchObject({ k: L - 1, kL: L - 1, m: L, nameStatements: L });
    });

    it("the limit cuts: L rows weighed, L + 1 read", () => {
      const [first] = walk(
        world(PROJECTS, specs),
        { trackedOnly: true },
        { ...unit, capacity: 10 * L, exact: false },
      ).pages;
      expect(first).toMatchObject({ k: L, kL: L, m: L, nameStatements: L });
    });

    it("exact cuts the page to one row while L rows were weighed", () => {
      const [first] = walk(
        world(PROJECTS, specs),
        { trackedOnly: true },
        { ...unit, capacity: L - 1, exact: true },
      ).pages;
      expect(first).toMatchObject({ k: 1, kL: L - 1, m: L, nameStatements: L });
    });

    it("a limit above L is clamped to L", () => {
      const [first] = walk(
        world(PROJECTS, specs),
        { trackedOnly: true },
        { ...unit, capacity: 10 * L, exact: false, limit: 200 },
      ).pages;
      expect(first).toMatchObject({ k: L, m: L, nameStatements: L });
    });
  });

  it("with exact, a weight that asks and one that does not give the same pages, byte for byte", () => {
    for (const capacity of [400, 3000, 24000]) {
      const context = world(10, mixed(10, 120));
      const asking = walk(context, {}, { capacity, exact: true, asks: true });
      const silent = walk(context, {}, { capacity, exact: true, asks: false });
      // The weights differ (a preview holds no name) but the page is the longest prefix the exact weights hold, which is
      // the digests' own either way, inside the page by the lower bounds.
      expect(silent.texts).toEqual(asking.texts);
    }
  });

  // The pages are cut at the equality: a page whose exact weights sum to exactly the capacity holds all of them (`longestPrefix`: > and not >=).
  // `takeByWeight`'s equality is held by agent-list-cursor.test.ts ("stops reading at the row that does not fit the budget").
  it("a page whose exact weights sum to exactly the capacity holds them all", () => {
    const { store, repository } = world(3, mixed(3, 40));
    const list = everything(repository, {});
    const exactOf = (sessions: readonly WorkSessionRecord[]) =>
      toSessionDigests(sessions, store.pendingOutstandingItemsForSessions(sessions.map((s) => s.id))).map((digest) =>
        itemWeight(digest),
      );
    const weights = exactOf(list);
    const lowers = list.map(weighLower);
    const sum = (values: readonly number[], count: number) => values.slice(0, count).reduce((n, value) => n + value, 0);
    // Not vacuous: the t where the lower bounds let one more row in, so the exact weights are what cut the page at t.
    const cuts = list
      .map((_, index) => index + 1)
      .filter((t) => t < list.length && sum(lowers, t + 1) <= sum(weights, t));
    expect(cuts.length).toBeGreaterThan(0);
    for (const t of cuts) {
      const page = repository.listByCursor(
        {},
        {
          limit: SESSION_DIGESTS_PAGE_LIMIT,
          budget: {
            capacity: sum(weights, t),
            frame: () => 0,
            weigh: (session: Omit<WorkSessionRecord, "projectName">, projectName: () => string | undefined) =>
              weighLower({ ...session, projectName: projectName() }),
            exact: exactOf,
          },
        },
      );
      expect(page.items).toHaveLength(t);
    }
  });
});

// `work_get_report` weighs a source's preview, which holds no name, so the names of a page of its sources are read in one
// statement whatever the projects on the page (its weight does not ask), as a page without a budget does.
describe("the source pages of a report read their names in one statement a page", () => {
  it("5 projects, 200 Sessions with evidence: one name statement and 5 rows on every page after the first", () => {
    const { store, db } = world(
      5,
      Array.from({ length: 200 }, (_, index) => ({
        project: index % 5,
        open: 0,
        openLength: 0,
        summary: 100 + ((index * 37) % 180),
        title: `S${index} ${"t".repeat(index % 13)}`,
        files: true,
      })),
    );
    const read = (cursor?: string) =>
      store.getReportSources({
        language: "zh-TW",
        period: "month",
        date: "2031-01-01",
        ...(cursor ? { cursor } : {}),
        limit: SESSION_DIGESTS_PAGE_LIMIT,
        budget: {
          capacity: 24_000,
          frame: (frame) => agentReportFrameLength(frame, 24_000, store.sessionSources()),
          weigh: agentSourceWeight,
        },
      });
    const first = read();
    if (first.outcome !== "report_sources") throw new Error(first.outcome);
    // The first page also holds the period report's own name read, so only the pages after it are counted.
    let cursor = "nextCursor" in first.completeness ? first.completeness.nextCursor : undefined;
    let pages = 0;
    while (cursor) {
      const { value: page, totals } = withReadProbe(db, () => read(cursor));
      if (page.outcome !== "report_sources") throw new Error(page.outcome);
      const names = [...totals.bySql]
        .filter(([sql]) => /^SELECT p\.id, p\.name FROM/.test(sql))
        .map(([, total]) => total);
      // Not vacuous: the page holds Sessions of more than one project, with their names.
      expect(new Set(page.sources.map((source) => source.session.projectName)).size).toBeGreaterThan(1);
      expect(names.reduce((n, total) => n + total.executions, 0)).toBe(1);
      expect(names.reduce((n, total) => n + total.rows, 0)).toBe(5);
      pages += 1;
      cursor = "nextCursor" in page.completeness ? page.completeness.nextCursor : undefined;
    }
    expect(pages).toBeGreaterThan(1);
  });
});
