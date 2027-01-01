import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { vmStepsAvailable, withReadProbe } from "../../packages/storage/src/index.js";
import {
  LIST_SEARCH_CHARGE_FUNCTION,
  PATH_SEARCH_ROW_BYTES,
  runListSearchScan,
  setListSearchScanProbe,
} from "../../packages/storage/src/list-search-scan.js";
import { throughIndex } from "../../packages/storage/src/database-schema.js";
import {
  GIVEN_PROJECT_TRACKED_SQL,
  TRACKED_PROJECT_NUMBER_SQL,
  TRACKED_PROJECT_SQL,
} from "../../packages/storage/src/query/single-candidate.js";
import { SearchRepository, type RecallOptions } from "../../packages/storage/src/search-repository.js";
import { normalizePath, pathBasename, pathMatchStrength } from "../../packages/storage/src/search-text.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { buildProjections } from "../helpers/build-projections.js";
import { observeReads } from "../helpers/observe-reads.js";
import { insertSearchPaths, SEARCH_PATH_ROWS_SQL } from "../helpers/search-path-rows.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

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
  keyClauses(alias: string, options: RecallOptions): { clauses: string[]; parameters: string[] };
}

/** The comparison as it was before the path walk: one scan of every row in scope for each queried path. */
function scanPerQuery(this: Internals, queried: string[], accumulate: Accumulate, options: RecallOptions): number {
  const db = (this as unknown as { db: WorkIntelligenceStore["databaseHandle"] }).db;
  const types = options.types && options.types.length > 0 ? options.types : null;
  const match = `(sp.basename = ?
       OR CASE WHEN ${LIST_SEARCH_CHARGE_FUNCTION}(octet_length(sp.path)) THEN instr(lower(sp.path), lower(?)) > 0
          ELSE 0 END)`;
  // The scope as the product built it then: the key columns, the content test, the tracked check, the Knowledge status.
  const given = options.projectId !== undefined;
  const statuses = options.knowledgeStatuses;
  const keys = this.keyClauses("sp", { ...options, types: undefined });
  const knowledge = [
    statuses ? `k.status IN (${statuses.map(() => "?").join(", ")})` : "k.status = 'active'",
    ...(options.kind ? ["k.kind = ?"] : []),
  ].join(" AND ");
  const scope = (path: string) => ({
    clause: [
      ...keys.clauses,
      match,
      given ? GIVEN_PROJECT_TRACKED_SQL : TRACKED_PROJECT_SQL("sp"),
      `(sp.doc_type = 'session' OR (${knowledge}))`,
    ]
      .join(" AND ")
      // A plain comparison is tested before the match, so a row of another project is not charged.
      .replaceAll(`sp.project = ${TRACKED_PROJECT_NUMBER_SQL}`, "sp.project_id = ?"),
    parameters: [
      ...keys.parameters,
      pathBasename(path),
      `${path}/`,
      ...(given ? [options.projectId!] : []),
      ...(statuses ?? []),
      ...(options.kind ? [options.kind] : []),
    ],
  });
  const source = types
    ? "json_each(?) wanted CROSS JOIN temp.search_path_rows sp INDEXED BY search_path_rows_type ON sp.doc_type = wanted.value"
    : "temp.search_path_rows sp";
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

const SYNTHETIC = { doc_type: "session", doc_date: "2026-02-01T00:00:00.000Z" } as const;

function syntheticWorld() {
  const directory = makeTemporaryDirectory("wi-path-walk-");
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
    const saved = store.recordKnowledge(
      {
        projectRoot: project.root,
        idempotencyKey: `walk-k-${index}`,
        kind: "gotcha",
        title: `Synthetic rule ${index}`,
        body: "Fictional body.",
        references: Array.from({ length: 1 + next(4) }, () => stored(project)),
      },
      "agent",
    );
    if (saved.outcome !== "knowledge_recorded") throw new Error("Expected Knowledge.");
    if (index % 7 === 0) {
      store.updateKnowledge(
        { projectRoot: project.root, knowledgeId: saved.knowledge.id, status: "archived" },
        "agent",
      );
    }
  }
  for (const sessionId of sessions.filter((_, index) => index % 11 === 0)) {
    store.setSessionVoid({ sessionId, voided: true, reason: "synthetic" });
  }
  buildProjections(store);
  // Spellings no write leaves, which only a hand-written row holds.
  const spellings = ["SRC/Loom/One.ts", "src//loom//two.ts", "/src/loom/", "", "a\u0000b/one.ts"];
  insertSearchPaths(
    store.databaseHandle,
    spellings.map((path, at) => ({ ...SYNTHETIC, doc_id: `spelled-${at}`, project_id: projects[0]!.id, path })),
  );
  store.updateProject(projects[2]!.id, { status: "paused" });
  return { store, projects, next, pick };
}

describe("recall path walk", () => {
  it("finds what one scan per queried path found, over random queries and scopes", { timeout: 60_000 }, () => {
    const { store, projects, next, pick } = syntheticWorld();
    const repository = new SearchRepository(store.databaseHandle);
    // `scanPerQuery` reads the rows the index held then.
    store.databaseHandle.function("path_basename", (path) => pathBasename(path as string));
    store.databaseHandle.exec(`CREATE TEMP TABLE search_path_rows AS
      SELECT *, path_basename(path) AS basename FROM (${SEARCH_PATH_ROWS_SQL});
      CREATE INDEX temp.search_path_rows_type ON search_path_rows(doc_type)`);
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
    insertSearchPaths(store.databaseHandle, [
      { ...SYNTHETIC, doc_id: "long-1", project_id: projects[0]!.id, path: long },
      { ...SYNTHETIC, doc_id: "long-2", project_id: projects[2]!.id, path: long },
      { ...SYNTHETIC, doc_type: "knowledge", doc_id: "long-3", project_id: projects[0]!.id, path: long },
    ]);
    const repository = new SearchRepository(store.databaseHandle);
    const queried = ["src", "index.ts", "no/such.ts"];
    expect(compared(repository, walk, queried, { limit: 8 }).overBound).toBe(3 * 2);
    expect(compared(repository, walk, queried, { limit: 8, types: ["knowledge"] }).overBound).toBe(2);
    expect(repository.recall({ paths: queried, limit: 8 }).completeness).toMatchObject({
      state: "partial",
      unresumable: { window: "search.pathRowBytes", examined: 6 },
    });
  });

  it("counts an over-cap path that only a project outside the tracked list holds, when no project is given", () => {
    const { store, projects } = syntheticWorld();
    const long = `lib/${"z".repeat(PATH_SEARCH_ROW_BYTES)}/index.ts`;
    insertSearchPaths(store.databaseHandle, [
      { ...SYNTHETIC, doc_id: "long-paused", project_id: projects[2]!.id, path: long },
    ]);
    const repository = new SearchRepository(store.databaseHandle);
    expect(compared(repository, walk, ["no/such.ts"], { limit: 8 }).overBound).toBe(1);
    expect(compared(repository, walk, ["no/such.ts"], { limit: 8, projectId: projects[0]!.id }).overBound).toBe(0);
  });

  it("judges a path that several projects hold once", () => {
    const { store } = syntheticWorld();
    const repository = new SearchRepository(store.databaseHandle);
    const { distinct } = store.databaseHandle
      .prepare('SELECT COUNT(DISTINCT path) AS "distinct" FROM search_paths')
      .get() as { distinct: number };
    const scans: Parameters<typeof setListSearchScanProbe>[0] = { scans: [] };
    setListSearchScanProbe(scans);
    compared(repository, walk, ["index.ts"], { limit: 8 });
    expect(scans.scans[0]!.rowsCharged).toBe(distinct);
  });
});

/** A tracked project with fixed rows, and `others` rows of a second tracked project under the same paths and names. */
function besideAnother(others: number) {
  const store = new WorkIntelligenceStore(":memory:");
  const directory = makeTemporaryDirectory("wi-path-beside-");
  cleanups.push(
    () => rmSync(directory, { recursive: true, force: true }),
    () => store.close(),
  );
  const [searched, other] = ["searched", "other"].map((name) => {
    const root = join(directory, name);
    mkdirSync(root);
    const project = store.addProject(name, root);
    store.updateProject(project.id, { status: "tracked" });
    return project;
  });
  const knowledge = store.recordKnowledge(
    {
      projectRoot: searched!.rootPath,
      idempotencyKey: "beside-k",
      kind: "gotcha",
      title: "Synthetic rule",
      body: "Fictional body.",
      references: ["src/wanted.ts"],
    },
    "agent",
  );
  if (knowledge.outcome !== "knowledge_recorded") throw new Error("Expected Knowledge.");
  buildProjections(store);
  const long = `src/${"y".repeat(PATH_SEARCH_ROW_BYTES)}/long.ts`;
  const pathOf = (prefix: string, i: number): string => {
    if (i % 40 === 0) return long;
    return ["src/wanted.ts", "src/wanted.ts", `src/m/f${i % 50}.ts`, `${prefix}/${i}.ts`][i % 4]!;
  };
  const insert = (length: number, prefix: string, project_id: string) =>
    insertSearchPaths(
      store.databaseHandle,
      Array.from({ length }, (_, i) => ({
        ...SYNTHETIC,
        doc_type: i % 2 === 0 ? ("session" as const) : ("knowledge" as const),
        doc_id: `${prefix}${i}`,
        project_id,
        path: pathOf(prefix, i),
      })),
    );
  insert(200, "own", searched!.id);
  insert(others, "far", other!.id);
  return { store, repository: new SearchRepository(store.databaseHandle), projectId: searched!.id, knowledge };
}

const SEARCHES = ["src/wanted.ts", "src/m", "no/such.ts"];

function searchedAlone(others: number) {
  const { store, repository, projectId, knowledge } = besideAnother(others);

  const measure = <T>(read: () => T) => {
    const { value, totals } = withReadProbe(store.databaseHandle, read);
    return { value, steps: totals.vmSteps! };
  };
  const ranked = (types?: Array<"session">) =>
    measure(() => compared(repository, walk, SEARCHES, { limit: 8, projectId, ...(types ? { types } : {}) }));
  const weighted = measure(() =>
    repository.knowledgeForWeightedPaths(new Map([["src/wanted.ts", 1]]), projectId, 5).map((entry) => entry.score),
  );
  return { all: ranked(), sessions: ranked(["session"]), weighted, id: knowledge.knowledge.id };
}

describe("recall path reads of one project", () => {
  it.skipIf(!vmStepsAvailable())(
    "take the same steps whatever another project holds under the same paths",
    { timeout: 60_000 },
    () => {
      const alone = searchedAlone(0);
      expect(alone.all.value.overBound).toBe(5 * 3);
      expect(alone.weighted.value).toHaveLength(1);
      for (const others of [1_000, 4_000, 16_000]) {
        const beside = searchedAlone(others);
        for (const name of ["all", "sessions"] as const) {
          expect(beside[name].value.overBound, `${name} ${others}`).toBe(alone[name].value.overBound);
          expect(beside[name].value.docs.length, `${name} ${others}`).toBe(alone[name].value.docs.length);
          expect(beside[name].steps, `${name} ${others}`).toBeLessThanOrEqual(alone[name].steps + 20);
        }
        expect(beside.weighted.value, `weighted ${others}`).toEqual(alone.weighted.value);
        expect(beside.weighted.steps, `weighted ${others}`).toBeLessThanOrEqual(alone.weighted.steps + 20);
      }
    },
  );

  it("seek every path read by project first, with the projects leading the joins", () => {
    const { store, repository, projectId } = besideAnother(10);
    for (const options of [{ limit: 8 }, { limit: 8, projectId, types: ["session" as const] }]) {
      const { reads } = observeReads(store.databaseHandle, () => compared(repository, walk, SEARCHES, options));
      const plans = reads.filter((read) => read.sql.includes("search_paths")).map((read) => read.plan);
      expect(plans).toHaveLength(3);
      expect(plans[0]).toMatch(/SCAN tracked\nSEARCH lead .*\nSEARCH sp USING PRIMARY KEY \(project=\?\)/);
      for (const plan of plans.slice(1)) {
        expect(plan).toMatch(
          /SCAN tracked\nSEARCH lead .*\nSCAN wanted VIRTUAL TABLE.*\nSEARCH sp USING PRIMARY KEY \(project=\? AND path_hash=\?\)\nSEARCH ref USING PRIMARY KEY \(knowledge=\? AND project=\? AND path_hash=\? AND n=\?\)\nSEARCH d USING INTEGER PRIMARY KEY/,
        );
      }
    }
    const only = observeReads(store.databaseHandle, () =>
      compared(repository, walk, SEARCHES, { limit: 8, projectId, types: ["knowledge"] }),
    ).reads.filter((read) => read.sql.includes("search_paths"));
    expect(only[0]!.plan).toMatch(/SEARCH ref USING PRIMARY KEY \(knowledge=\? AND project=\?\)/);
    const { reads } = observeReads(store.databaseHandle, () =>
      repository.knowledgeForWeightedPaths(new Map([["src/wanted.ts", 1]]), projectId, 5),
    );
    const references = reads.filter((read) => read.sql.includes("search_paths")).map((read) => read.plan);
    expect(references).toHaveLength(1);
    expect(references[0]).toMatch(
      /SCAN tracked\nSEARCH lead .*\nSCAN wanted VIRTUAL TABLE.*\nSEARCH sp USING PRIMARY KEY \(project=\? AND path_hash>\? AND path_hash<\?\)/,
    );
  });
});

/** `rows` rows: the queried file in `matched` Sessions, the rest spread over 200 other paths. */
function stepsOf(rows: number, matched: number, queries: number): number {
  const store = new WorkIntelligenceStore(":memory:");
  const root = makeTemporaryDirectory("wi-path-steps-");
  cleanups.push(
    () => rmSync(root, { recursive: true, force: true }),
    () => store.close(),
  );
  const project = store.addProject("Steps", root);
  store.updateProject(project.id, { status: "tracked" });
  buildProjections(store);
  insertSearchPaths(
    store.databaseHandle,
    Array.from({ length: rows }, (_, i) => ({
      ...SYNTHETIC,
      doc_id: `s${i}`,
      project_id: project.id,
      path: i < matched ? "src/wanted.ts" : `src/m/f${i % 200}.ts`,
    })),
  );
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
