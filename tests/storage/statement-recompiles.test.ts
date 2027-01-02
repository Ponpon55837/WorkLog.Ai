// A statement that one call runs once per row is compiled once (#659). Every run of a statement written with bare
// parameters can compile it again, by the Node that runs it: some on every Node, most on Node 24 alone.
import { mkdirSync, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PROJECTIONS, WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { rebound } from "../../packages/storage/src/prepared-statements.js";
import { resetProjection } from "../../packages/storage/src/projector/projector.js";
import { runImmediateTransaction } from "../../packages/storage/src/sqlite-transaction.js";
import { buildProjections } from "../helpers/build-projections.js";
import { createReadBudgetFixture, READ_BUDGET_PATHS } from "../helpers/read-budget-fixture.js";
import { statementRuns, type StatementRuns } from "../helpers/statement-compiles.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const RECORDS = 40;
/** Far fewer than the runs of a statement that runs once per record, far more than a call's fixed statements run. */
const FEW = 12;
/** SQLite compiles a PRAGMA before every run, and the full-text module compiles its own statements. */
const COMPILED_BY_SQLITE = /\bpragma|search_fts\b/i;

const NODE_24 = process.versions.node.startsWith("24.");
const roots: string[] = [];
const stores: WorkIntelligenceStore[] = [];

function openStore(): WorkIntelligenceStore {
  const store = new WorkIntelligenceStore(":memory:");
  stores.push(store);
  return store;
}

const at = (minute: number): string => new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString();

/** Sessions that each continue the last, over files they share, and Knowledge each of them applied. */
function seed(store: WorkIntelligenceStore, root: string): string[] {
  const project = store.addProject("Meadow", root);
  store.updateProject(project.id, { status: "tracked" });
  const sessions: string[] = [];
  const knowledge: string[] = [];
  for (let i = 0; i < RECORDS; i += 1) {
    const noted = store.recordKnowledge(
      {
        projectRoot: root,
        idempotencyKey: `rule-${i}`,
        kind: "gotcha",
        title: `Rule ${i}`,
        body: "A synthetic rule.",
        appliesTo: [`src/part-${i}/**`],
      },
      "agent",
    );
    if (noted.outcome !== "knowledge_recorded") throw new Error(noted.outcome);
    knowledge.push(noted.knowledge.id);
  }
  for (let i = 0; i < RECORDS; i += 1) {
    const saved = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: `work-${i}`,
      title: `Work ${i}`,
      summary: `A synthetic piece of work ${i}.`,
      completedAt: at(i),
      changedFiles: [`src/part-${i}/a.ts`, `src/part-${(i + 1) % RECORDS}/a.ts`, "README.md"],
      appliedKnowledgeIds: [knowledge[i]!],
      ...(sessions.length > 0 ? { parentSessionId: sessions.at(-1)! } : {}),
    });
    if (saved.outcome !== "finalized") throw new Error(saved.outcome);
    sessions.push(saved.session.id);
  }
  for (let i = 0; i < RECORDS / 2; i += 1) {
    // A page of its own project and one of the first: what is read once per page, and once per project.
    const other = join(root, `field-${i}`);
    mkdirSync(other);
    store.updateProject(store.addProject(`Field ${i}`, other).id, { status: "tracked" });
    for (const projectRoot of [root, other]) {
      const page = { projectRoot, slug: `page-${i}` };
      store.requestKnowledgePageUpdate({ ...page, title: `Page ${i}`, question: "What holds here?" });
      if (projectRoot === other) continue;
      const sections = [{ heading: "Rules", content: "One synthetic rule.", sourceSessionIds: [sessions[i]!] }];
      const saved = store.saveKnowledgePage({ ...page, idempotencyKey: `page-${i}`, sections });
      if (saved.outcome !== "knowledge_page_saved") throw new Error(saved.outcome);
    }
  }
  return sessions;
}

function resetProjections(db: DatabaseSync): void {
  runImmediateTransaction(db, () => {
    for (const projection of PROJECTIONS) resetProjection(db, projection);
  });
}

/** The statements a call ran more than a few times and compiled again as often. */
function compiledAgain(runs: ReadonlyMap<string, StatementRuns>): string[] {
  return [...runs]
    .filter(([sql, { compiles }]) => compiles > FEW && !COMPILED_BY_SQLITE.test(sql))
    .map(([sql, { runs: times, compiles }]) => `${compiles} of ${times} runs: ${sql.replace(/\s+/g, " ")}`);
}

afterAll(() => {
  for (const store of stores) store.close();
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

describe("a statement run once per row", () => {
  let store: WorkIntelligenceStore;
  let sessions: string[];

  beforeAll(() => {
    const root = makeTemporaryDirectory("work-intelligence-recompiles-");
    roots.push(root);
    store = openStore();
    sessions = seed(store, root);
    buildProjections(store);
  }, 60_000);

  const CALLS: ReadonlyArray<readonly [string, () => void]> = [
    ["the projections built from the facts", () => (resetProjections(store.databaseHandle), buildProjections(store))],
    ["the projections caught up", () => buildProjections(store)],
    ["the hotspots", () => void store.getHotspots({ limit: RECORDS })],
    ["the graph", () => void store.getGraph({})],
    ["a thread", () => void store.getThread(sessions[0]!)],
  ];

  it.each(CALLS)("is compiled once: %s", (name, call) => {
    if (name === "the projections caught up") {
      for (const sessionId of sessions.slice(0, RECORDS / 2))
        store.setSessionVoid({ sessionId, voided: true, reason: "Synthetic." });
    }
    const runs = statementRuns(store.databaseHandle, call);
    expect(Math.max(...[...runs.values()].map((each) => each.runs))).toBeGreaterThan(FEW);
    expect(compiledAgain(runs)).toEqual([]);
  });

  it("is compiled once: an export, its import, and the same file again", () => {
    let bundle!: ReturnType<typeof store.exportProjectData>;
    const projectIds = store.listProjects().map((project) => project.id);
    expect(
      compiledAgain(statementRuns(store.databaseHandle, () => void (bundle = store.exportProjectData({ projectIds })))),
    ).toEqual([]);
    const other = openStore();
    const run = () => void other.importProjectData({ bundle, remap: [] });
    expect(compiledAgain(statementRuns(other.databaseHandle, run))).toEqual([]);
    expect(compiledAgain(statementRuns(other.databaseHandle, run))).toEqual([]);
  });

  it("is compiled once: every read that has a budget", () => {
    const fixture = createReadBudgetFixture(RECORDS * 2);
    stores.push(fixture.store);
    buildProjections(fixture.store);
    const again = READ_BUDGET_PATHS.map(({ name, run }): [string, string[]] => [
      name,
      compiledAgain(statementRuns(fixture.store.databaseHandle, () => void run(fixture))),
    ]);
    expect(again.filter(([, statements]) => statements.length > 0)).toEqual([]);
  });

  it("is told from one compiled at each run", () => {
    const db = new DatabaseSync(":memory:");
    db.exec("CREATE TABLE numbers (id INTEGER PRIMARY KEY, value INTEGER)");
    const compiles = (sql: string): number | undefined =>
      statementRuns(db, () => {
        const read = db.prepare(sql);
        for (let i = 0; i < RECORDS; i += 1) read.all(i);
      }).get(sql)?.compiles;
    const limited = (parameter: string) => `SELECT id FROM numbers ORDER BY value LIMIT ${parameter}`;
    const ordered = (parameter: string) => `SELECT id FROM numbers WHERE value = ${parameter} ORDER BY value, id`;
    expect(compiles(limited("?"))).toBeGreaterThan(FEW);
    if (NODE_24) expect(compiles(ordered("?"))).toBeGreaterThan(FEW);
    expect(compiles(limited(rebound()))).toBe(0);
    expect(compiles(ordered(rebound()))).toBe(0);
    db.close();
  });
});
