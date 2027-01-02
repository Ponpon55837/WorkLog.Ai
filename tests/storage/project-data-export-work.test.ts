import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { ProjectDataExport } from "../../packages/core/src/index.js";
import { withProcessReadProbe, type ReadProbeTotals } from "../../packages/storage/src/query/read-probe.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { insertSyntheticSessions } from "../helpers/synthetic-project-export.js";
import { everyProject } from "../helpers/every-project.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

/** The work of one export of one project, beside a second project in the same database. */
interface Measured {
  fileRows: number;
  totals: ReadProbeTotals;
}

/** Sessions of `[the exported project, the other project]`. */
const SIZES = { small: [100, 50], large: [200, 50], otherLarger: [100, 150] } as const;
const measured = new Map<keyof typeof SIZES, Measured>();
const directories: string[] = [];

async function measure([sessions, otherSessions]: readonly [number, number]): Promise<Measured> {
  const directory = makeTemporaryDirectory("work-intelligence-export-work-");
  directories.push(directory);
  const databasePath = join(directory, "source.sqlite");
  const seed = new WorkIntelligenceStore(databasePath);
  const projectIds = ["exported", "other"].map((name) => {
    const projectRoot = join(directory, name);
    mkdirSync(projectRoot);
    const project = seed.addProject(name, projectRoot);
    seed.updateProject(project.id, { status: "tracked" });
    seed.finalizeSession({
      projectRoot,
      idempotencyKey: `template-${name}`,
      title: "Synthetic template",
      summary: "Synthetic.",
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: ["Synthetic next step"] },
    });
    return project.id;
  });
  seed.close();
  insertSyntheticSessions(databasePath, sessions, "template-exported", "exported-session");
  insertSyntheticSessions(databasePath, otherSessions, "template-other", "other-session");
  // A connection of its own: a statement the seeding left prepared would run uncounted.
  const store = new WorkIntelligenceStore(databasePath);
  try {
    const target = join(directory, "export.json");
    const { totals } = await withProcessReadProbe(() =>
      store.writeProjectDataExport({ projectIds: [projectIds[0]!] }, target),
    );
    const { tables } = JSON.parse(readFileSync(target, "utf8")) as ProjectDataExport;
    const fileRows = Object.values(tables).reduce((sum, rows) => sum + rows.length, 0);
    return { fileRows, totals };
  } finally {
    store.close();
  }
}

beforeAll(async () => {
  for (const [name, size] of Object.entries(SIZES)) measured.set(name as keyof typeof SIZES, await measure(size));
}, 60_000);

afterAll(() => {
  for (const directory of directories) rmSync(directory, { recursive: true, force: true });
});

// Counts, so a slow runner cannot move them.
describe("export of one project", () => {
  it("runs the same statements whatever the number of rows", () => {
    const [small, large] = [measured.get("small")!, measured.get("large")!];
    expect(large.fileRows).toBeGreaterThan(1.9 * small.fileRows);
    expect(large.totals.executions).toBe(small.totals.executions);
  });

  it("reads each row of the file twice", () => {
    const [small, large] = [measured.get("small")!, measured.get("large")!];
    // The walk that checks its table's order, then the row. The checks before them answer with no row.
    expect(large.totals.rows - small.totals.rows).toBe(2 * (large.fileRows - small.fileRows));
  });

  it("does the same work when another project grows", () => {
    const [small, other] = [measured.get("small")!, measured.get("otherLarger")!];
    expect(other.fileRows).toBe(small.fileRows);
    expect(other.totals.executions).toBe(small.totals.executions);
    expect(other.totals.rows).toBe(small.totals.rows);
  });

  it("finds the project's rows of every kind, and what they cite, by an index", () => {
    for (const { totals } of measured.values()) {
      // One index holds the open review requests of every project, at most one each: whether one stalled is read there.
      const walks = totals.unbounded
        .filter(({ sql }) => !sql.includes("INDEXED BY idx_agent_review_requests_open_project"))
        .filter(({ steps }) => steps.some((step) => /\bSCAN (?!json_each|SUBQUERY|CONSTANT)/.test(step)))
        .map(({ sql }) => sql);
      expect(walks).toEqual([]);
    }
  });
});

/** The query plan of every statement `run` prepares, taken while the export's list of Sessions is there. */
function plansOf(run: () => void): Array<{ sql: string; steps: string[] }> {
  const plans: Array<{ sql: string; steps: string[] }> = [];
  const prepare = DatabaseSync.prototype.prepare;
  const spy = vi.spyOn(DatabaseSync.prototype, "prepare").mockImplementation(function (this: DatabaseSync, sql) {
    const statement = prepare.call(this, sql);
    if (sql.startsWith("SELECT")) {
      const bound = Array.from(sql.matchAll(/\?/g), () => "[]");
      const steps = prepare.call(this, `EXPLAIN QUERY PLAN ${sql}`).all(...bound);
      plans.push({ sql, steps: steps.map(({ detail }) => String(detail)) });
    }
    return statement;
  });
  try {
    run();
  } finally {
    spy.mockRestore();
  }
  return plans;
}

describe("the Sessions of an export", () => {
  it("are looked up by their project only where Sessions themselves are read", () => {
    const store = new WorkIntelligenceStore(join(directories[0]!, "source.sqlite"));
    try {
      const plans = plansOf(() =>
        store.writeProjectDataExport(everyProject(store), join(directories[0]!, "plans.json")),
      );
      const throughSessions = plans.filter(({ steps }) => steps.some((step) => /sessions .*\(project_id=/.test(step)));
      expect(plans.length).toBeGreaterThan(100);
      expect(throughSessions.length).toBeGreaterThan(0);
      const read = throughSessions.map(({ sql }) => /^SELECT .*?\bFROM (?:\(SELECT \* FROM )?(\w+)/s.exec(sql)?.[1]);
      expect(new Set(read)).toEqual(new Set(["sessions"]));
    } finally {
      store.close();
    }
  });
});

// The Sessions wait in a side file that is read back through a buffer of 1 MiB.
describe("Sessions longer than the export's buffer", () => {
  it("are written as the whole-file export writes them", () => {
    const directory = makeTemporaryDirectory("work-intelligence-export-long-");
    directories.push(directory);
    const projectRoot = join(directory, "long");
    mkdirSync(projectRoot);
    const store = new WorkIntelligenceStore(join(directory, "source.sqlite"));
    try {
      const project = store.addProject("long", projectRoot);
      store.updateProject(project.id, { status: "tracked" });
      for (const [index, length] of [700_000, 700_000, 1_500_000, 10].entries())
        store.finalizeSession({
          projectRoot,
          idempotencyKey: `long-${index}`,
          title: "Synthetic long Session",
          summary: "字".repeat(length),
        });
      const target = join(directory, "export.json");
      store.writeProjectDataExport(everyProject(store), target);
      const written = JSON.parse(readFileSync(target, "utf8")) as ProjectDataExport;
      expect(written.tables).toEqual(store.exportProjectData(everyProject(store)).tables);
    } finally {
      store.close();
    }
  });
});
