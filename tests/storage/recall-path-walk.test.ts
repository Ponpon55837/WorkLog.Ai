import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { vmStepsAvailable, withReadProbe } from "../../packages/storage/src/index.js";
import {
  LIST_SEARCH_CHARGE_FUNCTION,
  PATH_SEARCH_ROW_BYTES,
  runListSearchScan,
  setListSearchScanProbe,
} from "../../packages/storage/src/list-search-scan.js";
import { byRowid, throughIndex } from "../../packages/storage/src/database-schema.js";
import { TRACKED_PROJECT_SQL } from "../../packages/storage/src/query/single-candidate.js";
import { SearchRepository, type RecallOptions } from "../../packages/storage/src/search-repository.js";
import { normalizePath, pathBasename, pathMatchStrength } from "../../packages/storage/src/search-text.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { buildProjections } from "../helpers/build-projections.js";

type DocType = "session" | "knowledge";

interface Matched {
  score: number;
  paths: string[];
}

interface Row {
  doc_type: DocType;
  doc_id: string;
  project_id: string;
  path: string;
  weight: number;
  doc_date: string;
}

type Accumulate = (
  type: DocType,
  id: string,
  projectId: string,
  date: string,
) => { pathScore: number; matchedPaths: Set<string> };

interface Internals {
  scorePaths(queried: string[], accumulate: Accumulate, options: RecallOptions): number;
  scopeClause(
    alias: string,
    options: RecallOptions,
    tracked: string,
    match: { sql: string; parameters: string[] },
  ): { clause: string; parameters: string[] };
}

/** The comparison as it was before the path walk: one scan of every row in scope for each queried path. */
function scanPerQuery(this: Internals, queried: string[], accumulate: Accumulate, options: RecallOptions): number {
  const db = (this as unknown as { db: WorkIntelligenceStore["databaseHandle"] }).db;
  const types = options.types && options.types.length > 0 ? options.types : null;
  const match = `(sp.basename = ?
       OR CASE WHEN ${LIST_SEARCH_CHARGE_FUNCTION}(octet_length(sp.path)) THEN instr(lower(sp.path), lower(?)) > 0
          ELSE 0 END)`;
  const scope = (path: string) =>
    this.scopeClause("sp", { ...options, types: undefined }, TRACKED_PROJECT_SQL("sp"), {
      sql: match,
      parameters: [pathBasename(path), `${path}/`],
    });
  const source = types
    ? `json_each(?) wanted CROSS JOIN ${byRowid("search_paths", "sp")} ON sp.doc_type = wanted.value`
    : byRowid("search_paths", "sp");
  const statement = db.prepare(
    `SELECT sp.doc_type, sp.doc_id, sp.project_id, sp.path, sp.weight, sp.doc_date
     FROM ${source}
     LEFT JOIN ${throughIndex("sqlite_autoindex_knowledge_1", "k")} ON sp.doc_type = 'knowledge' AND k.id = sp.doc_id
     WHERE ${scope("").clause}`,
  );
  const { scan } = runListSearchScan(
    db,
    1,
    () => {
      for (const path of queried) {
        const rows = statement.all(
          ...(types ? [JSON.stringify(types)] : []),
          ...scope(path).parameters,
        ) as unknown as Row[];
        const best = new Map<string, { row: Row; strength: number }>();
        for (const row of rows) {
          const strength = pathMatchStrength(row.path, path) * row.weight;
          const key = `${row.doc_type}:${row.doc_id}`;
          const held = best.get(key);
          const first = held && Buffer.compare(Buffer.from(row.path), Buffer.from(held.row.path)) < 0;
          if (strength > 0 && (!held || strength > held.strength || (strength === held.strength && first))) {
            best.set(key, { row, strength });
          }
        }
        for (const { row, strength } of best.values()) {
          const doc = accumulate(row.doc_type, row.doc_id, row.project_id, row.doc_date);
          doc.pathScore += strength * 4;
          doc.matchedPaths.add(row.path);
        }
      }
    },
    PATH_SEARCH_ROW_BYTES,
  );
  return scan.overBound;
}

function compared(
  repository: SearchRepository,
  compare: Internals["scorePaths"],
  queried: string[],
  options: RecallOptions,
): { overBound: number; docs: Array<[string, Matched]> } {
  const docs = new Map<string, { pathScore: number; matchedPaths: Set<string> }>();
  const overBound = compare.call(
    repository as unknown as Internals,
    queried,
    (type, id) => {
      const key = `${type}:${id}`;
      const doc = docs.get(key) ?? { pathScore: 0, matchedPaths: new Set<string>() };
      docs.set(key, doc);
      return doc;
    },
    options,
  );
  return {
    overBound,
    docs: [...docs]
      .map(([key, doc]): [string, Matched] => [key, { score: doc.pathScore, paths: [...doc.matchedPaths] }])
      .sort(([left], [right]) => (left < right ? -1 : 1)),
  };
}

const walk = (SearchRepository.prototype as unknown as Internals).scorePaths;

const cleanups: Array<() => void> = [];

afterEach(() => {
  setListSearchScanProbe(undefined);
  (SearchRepository.prototype as unknown as Internals).scorePaths = walk;
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

function random(seed: number): (below: number) => number {
  let state = seed;
  return (below) => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return Math.floor((state / 4_294_967_296) * below);
  };
}

const FOLDERS = ["src", "src/loom", "src/loom/deep", "lib", "lib/src", "docs", "Src/Upper", "café", "café", "a//b"];
const NAMES = ["index.ts", "index.ts", "one.ts", "two.ts", "README.md", "loom", "src", "É.ts", "x y.ts"];

function syntheticWorld() {
  const directory = mkdtempSync(join(tmpdir(), "wi-path-walk-"));
  const store = new WorkIntelligenceStore(":memory:");
  cleanups.push(
    () => rmSync(directory, { recursive: true, force: true }),
    () => store.close(),
  );
  const next = random(659);
  const pick = <T>(values: readonly T[]): T => values[next(values.length)]!;
  const projects = ["alpha", "beta", "gamma"].map((name) => {
    const root = join(directory, name);
    mkdirSync(root);
    const project = store.addProject(name, root);
    store.updateProject(project.id, { status: "tracked" });
    return { id: project.id, root, name };
  });
  const stored = (project: (typeof projects)[number]): string => {
    const path = `${pick(FOLDERS)}/${pick(NAMES)}`;
    const forms = [path, path, path, `${project.name}/${path}`, `./${path}`, `${path}:12`, `${path}#L4`, pick(NAMES)];
    return pick([...forms, join(project.root, path), path.replaceAll("/", "\\")]);
  };
  const sessions: string[] = [];
  for (let index = 0; index < 90; index += 1) {
    const project = pick(projects);
    const files = Array.from({ length: index === 0 ? 120 : 1 + next(6) }, () => stored(project));
    const saved = store.finalizeSession({
      projectRoot: project.root,
      idempotencyKey: `walk-${index}`,
      title: `Synthetic ${index}`,
      summary: "Fictional work.",
      completedAt: new Date(Date.UTC(2026, next(6), 1 + next(27), 12)).toISOString(),
      changedFiles: files,
      verification: { status: "passed" },
    });
    if (saved.outcome !== "finalized") throw new Error("Expected a Session.");
    sessions.push(saved.session.id);
  }
  for (let index = 0; index < 40; index += 1) {
    const project = pick(projects);
    const saved = store.recordKnowledge({
      projectRoot: project.root,
      idempotencyKey: `walk-k-${index}`,
      kind: "gotcha",
      title: `Synthetic rule ${index}`,
      body: "Fictional body.",
      references: Array.from({ length: 1 + next(4) }, () => stored(project)),
    });
    if (saved.outcome !== "knowledge_recorded") throw new Error("Expected Knowledge.");
    if (index % 7 === 0) {
      store.updateKnowledge({ projectRoot: project.root, knowledgeId: saved.knowledge.id, status: "archived" });
    }
  }
  for (const sessionId of sessions.filter((_, index) => index % 11 === 0)) {
    store.setSessionVoid({ sessionId, voided: true, reason: "synthetic" });
  }
  buildProjections(store);
  // Spellings no write leaves, which only a hand-written row holds.
  const row = store.databaseHandle.prepare("INSERT INTO search_paths VALUES (?, ?, ?, ?, ?, 1, ?)");
  for (const [at, path] of ["SRC/Loom/One.ts", "src//loom//two.ts", "/src/loom/", "", "a\u0000b/one.ts"].entries()) {
    row.run("session", sessions[at + 1]!, path, projects[0]!.id, pathBasename(path), "2026-02-01T00:00:00.000Z");
  }
  store.updateProject(projects[2]!.id, { status: "paused" });
  return { store, projects, next, pick };
}

describe("recall path walk", () => {
  it("finds what one scan per queried path found, over random queries and scopes", { timeout: 60_000 }, () => {
    const { store, projects, next, pick } = syntheticWorld();
    const repository = new SearchRepository(store.databaseHandle);
    const all = store.databaseHandle.prepare("SELECT DISTINCT path FROM search_paths").all() as Array<{ path: string }>;
    const contexts = projects.map(({ name, root }) => ({ name, rootPath: root }));
    const query = (): string => {
      const path = pick(all).path;
      const parts = path.split("/");
      const from = next(parts.length);
      const some = parts.slice(from, from + 1 + next(parts.length - from)).join("/");
      return pick([path, some, some, parts.at(-1)!, `other/${path}`, `${some}x`, some.toUpperCase(), "no/such.ts"]);
    };
    // Only the two instants are read; a resolved range would also carry the dates and zone.
    const range = { start: "2026-02-01", end: "2026-04-15" } as unknown as RecallOptions["range"];
    const seen = { docs: 0, overBound: 0 };
    for (let index = 0; index < 2_000; index += 1) {
      setListSearchScanProbe(next(3) === 0 ? { scans: [], maxRowBytes: 6 + next(20) } : undefined);
      const queried = Array.from({ length: 1 + next(pick([1, 4, 20])) }, query);
      const options: RecallOptions = {
        limit: 8,
        ...pick<Partial<RecallOptions>>([{}, {}, { types: ["session" as const] }, { types: ["knowledge" as const] }]),
        ...pick<Partial<RecallOptions>>([{}, {}, { projectId: pick(projects).id }]),
        ...pick<Partial<RecallOptions>>([{}, {}, { range }]),
      };
      const paths = [...new Set(queried.map((path) => normalizePath(path, contexts)).filter(Boolean))];
      const truth = compared(repository, scanPerQuery, paths, options);
      expect(compared(repository, walk, paths, options), JSON.stringify([paths, options])).toEqual(truth);
      seen.docs += truth.docs.length;
      seen.overBound += truth.overBound;
      if (index % 20 === 0) {
        const answer = () => ({
          recall: repository.recall({ ...options, paths: queried }),
          knowledge: repository.rankKnowledge({ q: queried.join(" "), status: "active", limit: 5 }),
        });
        const now = answer();
        (SearchRepository.prototype as unknown as Internals).scorePaths = scanPerQuery;
        const before = answer();
        (SearchRepository.prototype as unknown as Internals).scorePaths = walk;
        expect(now).toEqual(before);
      }
    }
    expect(seen.docs).toBeGreaterThan(2_000);
    expect(seen.overBound).toBeGreaterThan(2_000);
  });

  it("counts a path over the cap once for each row in scope and each query of another file name", () => {
    const { store, projects } = syntheticWorld();
    const long = `src/${"y".repeat(PATH_SEARCH_ROW_BYTES)}/index.ts`;
    const row = store.databaseHandle.prepare("INSERT INTO search_paths VALUES (?, ?, ?, ?, 'index.ts', 1, ?)");
    for (const [type, id, project] of [
      ["session", "long-1", projects[0]!.id],
      ["session", "long-2", projects[2]!.id],
      ["knowledge", "long-3", projects[0]!.id],
    ] as const) {
      row.run(type, id, long, project, "2026-02-01T00:00:00.000Z");
    }
    const repository = new SearchRepository(store.databaseHandle);
    const queried = ["src", "index.ts", "no/such.ts"];
    expect(compared(repository, walk, queried, { limit: 8 }).overBound).toBe(3 * 2);
    expect(compared(repository, walk, queried, { limit: 8, types: ["knowledge"] }).overBound).toBe(2);
    expect(repository.recall({ paths: queried, limit: 8 }).completeness).toMatchObject({
      state: "partial",
      unresumable: { window: "search.pathRowBytes", examined: 6 },
    });
  });
});

/** `rows` rows: the queried file in `matched` Sessions, the rest spread over 200 other paths. */
function stepsOf(rows: number, matched: number, queries: number): number {
  const store = new WorkIntelligenceStore(":memory:");
  const root = mkdtempSync(join(tmpdir(), "wi-path-steps-"));
  cleanups.push(
    () => rmSync(root, { recursive: true, force: true }),
    () => store.close(),
  );
  const project = store.addProject("Steps", root);
  store.updateProject(project.id, { status: "tracked" });
  buildProjections(store);
  const insert = store.databaseHandle.prepare(
    `INSERT INTO search_paths
     WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i + 1 < ?)
     SELECT 'session', printf('s%06d', i), CASE WHEN i < ? THEN 'src/wanted.ts' ELSE printf('src/m/f%03d.ts', i % 200) END,
       ?, CASE WHEN i < ? THEN 'wanted.ts' ELSE printf('f%03d.ts', i % 200) END, 1, '2026-02-01T00:00:00.000Z' FROM n`,
  );
  insert.run(rows, matched, project.id, matched);
  const repository = new SearchRepository(store.databaseHandle);
  const queried = ["src/wanted.ts", ...Array.from({ length: queries - 1 }, (_, index) => `absent/${index}.ts`)];
  const { totals } = withReadProbe(store.databaseHandle, () =>
    compared(repository, walk, queried, { limit: 8, types: ["session"] }),
  );
  return totals.vmSteps!;
}

describe("recall path walk steps", () => {
  it.skipIf(!vmStepsAvailable())("follow the matched rows, not the stored rows or the queried paths", () => {
    const base = stepsOf(1_000, 10, 1);
    expect(stepsOf(20_000, 10, 1)).toBeLessThanOrEqual(base + 100);
    expect(stepsOf(20_000, 10, 20)).toBeLessThanOrEqual(base + 100);
    const many = stepsOf(20_000, 5_000, 1);
    expect(many - base).toBeGreaterThan(4_990 * 10);
    expect(many - base).toBeLessThan(4_990 * 60);
  });
});
