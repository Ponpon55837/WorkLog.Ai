import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { createWorkIntelligenceMcpServer } from "../../apps/mcp/src/server.js";
import { apiRoutes } from "../../apps/server/src/routes/index.js";
import { createApiHandler } from "../../apps/server/src/server.js";
import {
  PROJECT_DATA_EXPORT_COLUMNS,
  PROJECT_DATA_TABLES,
  previousReportRange,
  type ProjectDataExport,
  type ProjectDataTable,
} from "../../packages/core/src/index.js";
import { importedTextListSchema, storedKnowledgeCandidateOverlapsSchema } from "../../packages/schema/src/index.js";
import { LATEST_SCHEMA_VERSION, WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { IMPORTED_JSON_SHAPES } from "../../packages/storage/src/project-data-json-shapes.js";
import { buildProjections } from "../helpers/build-projections.js";
import { IMPORT_PATHS, importThrough, type ImportPath } from "../helpers/import-paths.js";
import { boundaryValues } from "../helpers/json-shape-values.js";
import { seedProjectDataWorld } from "../storage/project-data-world.js";
import { everyProject } from "../helpers/every-project.js";

// #659: shape(c) ⊆ readable(c), for the values at the edge of every column's shape, over every read of the REST API and
// of the MCP server. Columns, values, routes and operations are listed by the product, so a new one is in by itself or
// fails here until it says how it is read. Synthetic data only.

type Tables = ProjectDataExport["tables"];
type Answers = Map<string, string>;

const DAY_MS = 86_400_000;
const WEEK = { from: "2026-09-14", to: "2026-09-27" };

/** A calendar's values are the days of its own row (`reportCalendarIssue`): the days in UTC, and the furthest zones. */
function calendars(): string[] {
  const from = Date.parse(WEEK.from);
  const days = Array.from({ length: 14 }, (_day, index) => from + index * DAY_MS);
  const instants = [Date.parse(previousReportRange("week", WEEK).from), ...days, from + 14 * DAY_MS];
  return [0, -DAY_MS, DAY_MS].map((shift) => JSON.stringify(instants.map((instant) => instant + shift)));
}

/** The columns `createProjectDataRowChecker` checks: their shapes are there, and none has a value outside its schema. */
const ROW_CHECKED: Record<string, () => string[]> = {
  "knowledge_feedback.seen_json": () => boundaryValues(importedTextListSchema),
  "knowledge_candidates.overlaps_json": () => boundaryValues(storedKnowledgeCandidateOverlapsSchema),
  "report_synthesis_requests.calendar_json": calendars,
};

/** An import makes this value from the usage reports of the file, so the export is not compared with the file's. */
const COMPUTED = "knowledge.review_json";

interface Column {
  table: ProjectDataTable;
  column: string;
  place: string;
  values: string[];
}

function columnsWithValues(): Column[] {
  return Object.entries(IMPORTED_JSON_SHAPES).flatMap(([table, shapes]) =>
    Object.entries(shapes).map(([column, shape]: [string, string | { schema: unknown }]) => {
      const place = `${table}.${column}`;
      const make = ROW_CHECKED[place];
      if (shape === "row checker" && !make) throw new Error(`${place} is checked with its row: say its values here.`);
      const values = make
        ? make()
        : boundaryValues(typeof shape === "string" ? z.unknown() : (shape.schema as z.ZodType));
      return { table: table as ProjectDataTable, column, place, values };
    }),
  );
}

const ids = (tables: Tables, table: ProjectDataTable): string[] => tables[table].map((row) => String(row.id));
const PATH_PARAMETERS: Record<string, (tables: Tables, pattern: string) => string[]> = {
  sessionId: (tables) => ids(tables, "sessions"),
  knowledgeId: (tables) => ids(tables, "knowledge"),
  pageId: (tables) => ids(tables, "knowledge_pages"),
  versionId: (tables) => ids(tables, "knowledge_page_versions"),
  summaryId: (tables) => ids(tables, "report_summaries"),
  requestId: (tables, pattern) =>
    ids(
      tables,
      pattern.includes("/outstanding-cleanup/")
        ? "outstanding_cleanup_requests"
        : pattern.includes("/backfill/")
          ? "metadata_backfill_requests"
          : "report_synthesis_requests",
    ),
};

/** The project that has a row in every table. */
const project = (tables: Tables): string => String(tables.knowledge_pages[0]!.project_id);
const projectRoot = (tables: Tables): string =>
  String(tables.projects.find(({ id }) => id === project(tables))!.root_path);
const root = (tables: Tables): string => encodeURIComponent(projectRoot(tables));
const RANGE = `from=${WEEK.from}&to=${WEEK.to}`;
const REPORT = `period=week&${RANGE}`;
/** The queries of a route that needs one, or that reads more with one; any other is asked without. */
const QUERIES: Record<string, (tables: Tables) => string[]> = {
  "/api/sessions": () => ["", "limit=50", "q=Fictional", "verification=passed", "q=zzqx"],
  "/api/threads/:sessionId/segment": (tables) => {
    const [after, before] = ids(tables, "sessions");
    return [`after=${after}&before=${before}`];
  },
  "/api/graph": (tables) => ["", `projectId=${project(tables)}&includeDerived=true`],
  "/api/graph/path": (tables) => {
    const [from, to] = ids(tables, "sessions");
    return [`from=session:${from}&to=session:${to}&includeDerived=true`];
  },
  "/api/insights/activity": () => [RANGE],
  "/api/insights/hotspots": () => ["", "groupBy=directory"],
  "/api/insights/hotspots/sessions": (tables) =>
    ["README.md", "a", "$x"].map((path) => `projectId=${project(tables)}&path=${encodeURIComponent(path)}`),
  "/api/context": (tables) => ["", `projectRoot=${root(tables)}`],
  "/api/search": (tables) => ["q=Fictional", `q=a&projectRoot=${root(tables)}`],
  "/api/knowledge": () => ["", "q=Fictional", "possiblyStale=true", "unreported=true", "status=archived"],
  "/api/knowledge/:knowledgeId/fork": (tables) => [`projectRoot=${root(tables)}`],
  "/api/knowledge/:knowledgeId/history": (tables) => [
    `projectRoot=${root(tables)}`,
    `projectRoot=${root(tables)}&limit=5`,
  ],
  "/api/knowledge-pages": () => ["", "limit=50"],
  "/api/knowledge-pages/search": () => ["q=Fictional"],
  "/api/reports": () => [REPORT, `${REPORT}&view=full`],
  "/api/reports/export": () => [`${REPORT}&format=markdown`],
  "/api/reports/synthesis-state": () => [REPORT],
  "/api/reports/summaries": () => ["", "currentOnly=false"],
  "/api/reports/summaries/:summaryId/presentation/export": () => ["revision=1", "revision=0"],
  "/api/backfill/metadata/preview": (tables) => ["", `projectRoot=${root(tables)}`],
  "/api/imports/handoffs/preview": (tables) => [`projectRoot=${root(tables)}`],
  "/api/outstanding-items": () => ["", "status=completed"],
};
/** Routes that read no project data. */
const OTHER_ROUTES = new Set([
  "/api/events",
  "/api/health",
  "/api/system/status",
  "/api/backups",
  "/api/usage/projects",
  "/api/usage/scan",
]);

function paths(tables: Tables, pattern: string): string[] {
  const parameters = [...pattern.matchAll(/:(\w+)/g)].map(([, name]) => name!);
  const filled = parameters.reduce(
    (made, name) => {
      const values = PATH_PARAMETERS[name];
      if (!values) throw new Error(`${pattern}: say here which rows ${name} names.`);
      return made.flatMap((path) =>
        values(tables, pattern).map((id) => path.replace(`:${name}`, encodeURIComponent(id))),
      );
    },
    [pattern],
  );
  const queries = QUERIES[pattern]?.(tables) ?? [""];
  return filled.flatMap((path) => queries.map((query) => (query ? `${path}?${query}` : path)));
}

/** The arguments of every read operation of the MCP server, and of the reads that also move their request on. */
const OPERATIONS: Record<string, (tables: Tables) => Array<Record<string, unknown>>> = {
  work_get_project_status: (tables) => [{ projectRoot: projectRoot(tables) }],
  work_get_session: (tables) =>
    ids(tables, "sessions").flatMap((sessionId) => [
      { sessionId },
      { sessionId, view: "completion" },
      { sessionId, view: "handoff" },
    ]),
  work_list_sessions: () => [{}, { query: "Fictional" }],
  work_list_outstanding_items: () => [{}],
  work_list_outstanding_cleanup_requests: () => [{}],
  work_get_outstanding_cleanup_context: (tables) =>
    ids(tables, "outstanding_cleanup_requests").map((requestId) => ({ requestId })),
  work_recall: (tables) => [{ projectRoot: projectRoot(tables), q: "Fictional" }],
  work_search: () => [{ q: "Fictional" }, { q: "a" }],
  work_get_context: (tables) => [{}, { projectRoot: projectRoot(tables) }],
  work_get_file_history: (tables) =>
    ["README.md", "a", "$x"].map((path) => ({ projectRoot: projectRoot(tables), paths: [path] })),
  work_search_knowledge: () => [{}, { query: "Fictional" }],
  work_get_knowledge_history: (tables) =>
    ids(tables, "knowledge").flatMap((knowledgeId) => [
      { knowledgeId },
      { knowledgeId, view: "current" },
      { knowledgeId, view: "changes" },
    ]),
  work_get_knowledge_page_context: (tables) => [
    { projectRoot: projectRoot(tables), slug: tables.knowledge_pages[0]!.slug },
  ],
  work_get_graph: () => [{}, { includeDerived: true }],
  work_get_graph_path: (tables) => {
    const [from, to] = ids(tables, "sessions");
    return [{ from: `session:${from}`, to: `session:${to}` }];
  },
  work_get_report: () => [
    { period: "week", ...WEEK },
    { period: "week", ...WEEK, view: "full" },
  ],
  work_export_report: () => [{ period: "week", ...WEEK, format: "markdown" }],
  work_list_report_synthesis_requests: () => [{}],
  work_preview_metadata_backfill: () => [{}],
  work_list_metadata_backfill_requests: () => [{}],
  work_preview_handoff_import: (tables) => [{ projectRoot: projectRoot(tables) }],
  work_get_report_context: (tables) => ids(tables, "report_synthesis_requests").map((requestId) => ({ requestId })),
  work_get_knowledge_candidate_context: (tables) =>
    ids(tables, "knowledge_candidate_requests").map((requestId) => ({ requestId })),
  work_get_agent_review_context: (tables) => ids(tables, "agent_review_requests").map((requestId) => ({ requestId })),
  work_get_metadata_backfill_context: (tables) =>
    ids(tables, "metadata_backfill_requests").map((requestId) => ({ requestId })),
};

/** What an answer says it is: its outcome or its error, and nothing of what it holds. */
function verdict(text: string): string {
  const { outcome, code, error } = JSON.parse(text) as { outcome?: string; code?: string; error?: string };
  return String(outcome ?? code ?? error ?? "answer");
}

const closing: Array<() => Promise<void> | void> = [];

/**
 * A new request of each kind, whose context an Agent reads: an import carries no open one, so the rows a context is made
 * from are the imported ones and the request is this store's own.
 */
function openRequests(store: WorkIntelligenceStore, tables: Tables): Record<string, string> {
  const projectId = project(tables);
  const opened = {
    work_get_report_context: store.createReportSynthesisRequest({ period: "week", ...WEEK, projectId }),
    work_get_knowledge_candidate_context: store.requestKnowledgeCandidates(projectRoot(tables)),
    work_get_agent_review_context: store.createAgentReviewRequest({ projectId, idempotencyKey: "new-review" }),
    work_get_metadata_backfill_context: store.createMetadataBackfillRequest({ projectId }),
    work_get_outstanding_cleanup_context: store.createOutstandingCleanupRequest({ projectId, idempotencyKey: "new" }),
  };
  return Object.fromEntries(
    Object.entries(opened).map(([operation, result]) => [operation, "request" in result ? result.request.id : ""]),
  );
}

/** What each read of the store says of itself. The reads that move a request on come last. */
async function readEverything(store: WorkIntelligenceStore, tables: Tables): Promise<Answers> {
  const answers: Answers = new Map();
  const opened = openRequests(store, tables);
  const http = createServer(createApiHandler(store));
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
  const address = http.address();
  if (!address || typeof address === "string") throw new Error("The test API has no TCP address.");
  const routes = apiRoutes.filter(({ method, pattern }) => method === "GET" && !OTHER_ROUTES.has(pattern));
  for (const path of routes.flatMap(({ pattern }) => paths(tables, pattern))) {
    const response = await fetch(`http://127.0.0.1:${address.port}${path}`);
    answers.set(`GET ${path}`, `${response.status} ${verdict(await response.text())}`);
  }
  await new Promise<void>((resolve) => http.close(() => resolve()));

  const client = new Client({ name: "test-client", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = createWorkIntelligenceMcpServer(store, "9.9.9", LATEST_SCHEMA_VERSION);
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  const { tools } = await client.listTools();
  const dispatchers = new Map(
    tools.flatMap(({ name, inputSchema }) =>
      (inputSchema.properties as { operation: { enum: string[] } }).operation.enum.map((operation) => [
        operation,
        name,
      ]),
    ),
  );
  const reads = [...dispatchers].filter(([, name]) => name === "work_read").map(([operation]) => operation);
  expect(reads.filter((operation) => !OPERATIONS[operation])).toEqual([]);
  const calls = Object.entries(OPERATIONS).flatMap(([operation, inputs]) => [
    ...inputs(tables).map((input) => ({ operation, input, read: `${operation} ${JSON.stringify(input)}` })),
    ...(opened[operation]
      ? [{ operation, input: { requestId: opened[operation] }, read: `${operation} of a new request` }]
      : []),
  ]);
  for (const { operation, input, read } of calls) {
    const result = await client.callTool({
      name: dispatchers.get(operation)!,
      arguments: { operation, arguments: input },
    });
    const [content] = result.content as Array<{ text: string }>;
    answers.set(read, `${result.isError ? "error " : ""}${verdict(content!.text)}`);
  }
  await client.close();
  return answers;
}

const directory = mkdtempSync(join(tmpdir(), "work-intelligence-shape-enumeration-"));
let world: ProjectDataExport;
/** What each read says of the world as it was seeded. */
let unedited: Answers;

function imported(path: ImportPath, bundle: ProjectDataExport): WorkIntelligenceStore {
  const store = new WorkIntelligenceStore(":memory:");
  closing.push(() => store.close());
  importThrough(path, store, bundle);
  for (const { id } of store.listProjects()) store.updateProject(id, { status: "tracked" });
  buildProjections(store);
  return store;
}

beforeAll(async () => {
  const { store } = seedProjectDataWorld(directory);
  world = store.exportProjectData(everyProject(store));
  for (const row of world.tables.report_synthesis_requests)
    Object.assign(row, { time_zone: "UTC", calendar_json: calendars()[0] });
  store.close();
  unedited = await readEverything(imported("bundle", world), world.tables);
});
afterAll(async () => {
  for (const close of closing) await close();
  rmSync(directory, { recursive: true, force: true });
});

/** The file with the next value of every column in every row; `turn` counts on so that each value has its turn. */
function edgeOf(columns: Column[], turn: number): ProjectDataExport {
  const bundle = structuredClone(world);
  for (const { table, column, values } of columns)
    bundle.tables[table].forEach((row, index, rows) => {
      row[column] = values[(turn * rows.length + index) % values.length]!;
    });
  return bundle;
}

const TURNS = 16;
const UNREADABLE_REPORT = "409 report_unreadable";

/** The project data of a store, with one time for all projects in place of when `imported` began to track them. */
function projectRows(store: WorkIntelligenceStore): Tables {
  const { tables } = store.exportProjectData(everyProject(store));
  return { ...tables, projects: tables.projects.map((row) => ({ ...row, updated_at: row.created_at! })) };
}

/** One column of the rows by their ids. JSON null of a column that may be SQL NULL is stored as that. */
const valuesById = (rows: Tables[ProjectDataTable], column: string): Record<string, unknown> =>
  Object.fromEntries(rows.map((row) => [String(row.id), row[column] === "null" ? null : row[column]]));

const columns = columnsWithValues();

describe("every value at the edge of a column's shape is read (#659)", () => {
  it("has values for each exported JSON column, and a row to put them in", () => {
    const exported = PROJECT_DATA_TABLES.flatMap((table) =>
      PROJECT_DATA_EXPORT_COLUMNS[table].filter((column) => column.endsWith("_json")).map((name) => `${table}.${name}`),
    );
    expect(columns.map(({ place }) => place).sort()).toEqual(exported.sort());
    for (const { place, table, values } of columns) {
      expect(values.length, place).toBeGreaterThan(0);
      // Each turn puts one value in each row, so a column with more values needs more turns.
      expect(world.tables[table].length * TURNS, place).toBeGreaterThanOrEqual(values.length);
    }
  });

  it.each(Array.from({ length: TURNS }, (_turn, turn) => turn))(
    "imports, reads and exports them: turn %i",
    async (turn) => {
      const file = edgeOf(columns, turn);
      const [store, streamed] = IMPORT_PATHS.map((path) => imported(path, file));
      const exported = projectRows(store!);
      expect(projectRows(streamed!), "both import paths store the same").toEqual(exported);
      for (const { table, column, place } of columns.filter(({ place }) => place !== COMPUTED))
        expect(valuesById(exported[table], column), place).toEqual(valuesById(file.tables[table], column));

      const again = importThrough("bundle", streamed!, { ...file, tables: exported });
      for (const counts of [again.additions, again.updates, again.conflicts])
        expect(Object.values(counts).filter((count) => count > 0)).toEqual([]);
      expect(projectRows(imported("stream", { ...file, tables: exported }))).toEqual(exported);

      const answers = await readEverything(store!, file.tables);
      const changed = [...unedited].filter(([read, answer]) => answers.get(read) !== answer);
      // A report with a block that cites a Session outside its own sources says so; nothing else answers in another way.
      expect(
        changed.filter(([read]) => !/\/presentation/.test(read) || answers.get(read) !== UNREADABLE_REPORT),
      ).toEqual([]);
    },
  );
});
