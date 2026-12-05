import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import type {
  Completeness,
  GraphEdge,
  GraphNode,
  GraphNodeTotals,
  GraphPageInfo,
  GraphPathQuery,
  GraphPathResult,
  GraphQuery,
  GraphQueryResult,
  GraphResult,
  GraphSkippedResult,
  PartialReason,
  PolicyDecision,
  ProjectRecord,
  VerificationSummary,
} from "@work-intelligence/core";
import { COMPLETE, KEYSET_CURSOR_SHAPES } from "@work-intelligence/core";
import { truncateText } from "@work-intelligence/shared";
import { throughIndex } from "./database-schema.js";
import { coChangedEdges, shortestPath } from "./graph-derivation.js";
import { GraphPathSearch } from "./graph-path-search.js";
import type { CursorValue } from "./query/cursor-codec.js";
import {
  clampLimit,
  mergedInKeyOrder,
  readDatabaseId,
  readKeysetCursor,
  resumeCursor,
  type KeysetFilter,
  type KeysetScope,
  type KeysetSpec,
} from "./query/keyset.js";
import {
  anchoredLinkCandidates,
  type AnchoredLinkCandidate,
  type AnchoredLinks,
  type ReadMeter,
} from "./query/link-candidates.js";
import { parseChangedFiles, parseJson } from "./session-record-codecs.js";
import { runReadTransaction } from "./sqlite-transaction.js";

interface GraphBuilderDependencies {
  /** The tracked projects, in the order of the project list. */
  listTrackedProjects(): ProjectRecord[];
  getProjectById(projectId: string): ProjectRecord | undefined;
  checkProjectRoot(projectRoot: string): PolicyDecision;
  checkProjectById(projectId: string): PolicyDecision;
}

type RecordedEdge = Omit<GraphEdge, "provenance" | "reason">;
type RecordedGraphResult =
  | (Omit<GraphResult, "edges"> & { edges: RecordedEdge[]; pageSessions: PageSession[] })
  | GraphSkippedResult
  | { outcome: "invalid_cursor"; reason: string };

/** A Session the page listed, with the files it changed (the input of derived co-change edges). */
interface PageSession {
  projectId: string;
  changedFiles: string[];
}

/**
 * A place in the walk. `phase` 0 lists projects in ID order (`projectOffset` is the next project's place in that
 * order), then the scope's Knowledge whose Session lies outside the scope, one project at a time in project ID order:
 * `(at, seq)` = `(updated_at, walk_seq)` of the last row listed (with `stage` `FOREIGN_FROM`, of the row the next page
 * starts at), descending inside a project; the next page reads that row's project back by its unique `walk_seq`, so no
 * place in a list that may change between pages is kept. `projectOffset - FOREIGN_STEP` counts the projects the step
 * has started, so the place moves forward when the walk enters the next project. 1 walks Sessions newest first by `(at,
 * seq)` = `(completed_at, walk_seq)`, 2 walks Knowledge without a Session newest first by `(at, seq)` = `(updated_at,
 * walk_seq)`, 3 walks voided Sessions by `seq` = `walk_seq` descending for the Knowledge still active under them.
 * Inside a Session, `stage` names the part the next page resumes in and `(subAt, subSeq)` the last row of it already
 * decided: files by array place, Knowledge by `(updated_at, walk_seq)` descending, Evidence by `(captured_at,
 * walk_seq)` ascending, links by the link's `walk_seq`. `DONE` puts the place after the whole Session (or at the start
 * of a phase).
 */
interface GraphPosition {
  phase: number;
  projectOffset: number;
  at: string;
  seq: number;
  stage: number;
  subAt: string;
  subSeq: number;
}

type SessionKey = { id: string; project_id: string; completed_at: string; walk_seq: number };
type SessionBody = { anchor: number; title: string; changed_files_json: string; verification_json: string | null };
type KnowledgeRow = {
  anchor: number;
  id: string;
  project_id: string;
  session_id: string | null;
  kind: string;
  title: string;
  status: string;
  tags_json: string;
  updated_at: string;
  walk_seq: number;
};
type UnattachedKnowledgeRow = Omit<KnowledgeRow, "anchor">;
type EvidenceRow = {
  anchor: number;
  id: string;
  session_id: string;
  project_id: string;
  kind: string;
  reference: string;
  summary: string | null;
  captured_at: string;
  walk_seq: number;
};

const PROJECTS = 0;
const SESSIONS = 1;
const PROJECT_KNOWLEDGE = 2;
const VOIDED_KNOWLEDGE = 3;
/** Both Knowledge phases list Knowledge under its project: the API names them as one. */
const PHASE_NAMES: readonly GraphPageInfo["phase"][] = [
  "projects",
  "sessions",
  "project_knowledge",
  "project_knowledge",
];
const FILES = 1;
const KNOWLEDGE = 2;
const EVIDENCE = 3;
const LINKS = 4;
const DONE = 5;
/** `projectOffset` of the first project's out-of-scope Knowledge: past any project list, and fixed, so a list that grows
 * or shrinks between pages never moves a cursor back into project nodes. */
const FOREIGN_STEP = 2 ** 31;
/** `stage` of an out-of-scope place whose row is not listed yet: the next page starts at that row, not after it. */
const FOREIGN_FROM = 0;
const NEWEST = "9999-12-31T23:59:59.999Z";
const OLDEST = "0000-01-01T00:00:00.000Z";
const LAST = Number.MAX_SAFE_INTEGER;
const START: GraphPosition = {
  phase: PROJECTS,
  projectOffset: 0,
  at: NEWEST,
  seq: LAST,
  stage: DONE,
  subAt: OLDEST,
  subSeq: 0,
};
/** A Session's first anchored batch; each later batch of the page doubles, so a page of few Sessions reads few keys. */
const FIRST_BATCH = 4;
const DEFAULT_CO_CHANGE_SESSIONS = 3;
const PATH_SEARCH_LIMITS = { maxNodes: 500, maxEdges: 1_000 };
/** The path search reads as many Sessions as a graph page allows, so a relay older than the newest 50 is still seen. */
const PATH_SEARCH_SESSION_LIMIT = 200;

/** The order of the walk: the sub-key of the Knowledge stage runs newest first, every other one in its list order. */
function compareGraphPositions(left: readonly CursorValue[], right: readonly CursorValue[]): number {
  const directions = [1, 1, -1, -1, 1];
  for (let index = 0; index < directions.length; index += 1) {
    if (left[index] !== right[index]) return (left[index]! < right[index]! ? -1 : 1) * directions[index]!;
  }
  const subDirection = (left[0] === SESSIONS || left[0] === VOIDED_KNOWLEDGE) && left[4] === KNOWLEDGE ? -1 : 1;
  for (const index of [5, 6]) {
    if (left[index] !== right[index]) return (left[index]! < right[index]! ? -1 : 1) * subDirection;
  }
  return 0;
}

const GRAPH_WALK: KeysetSpec<GraphPosition> = {
  ...KEYSET_CURSOR_SHAPES.graph,
  class: "display",
  columns: [
    { sql: "phase", direction: "asc", kind: "integer", read: (position) => position.phase },
    { sql: "project_offset", direction: "asc", kind: "integer", read: (position) => position.projectOffset },
    { sql: "at", direction: "desc", kind: "timestamp", read: (position) => position.at },
    { sql: "seq", direction: "desc", kind: "integer", read: (position) => position.seq },
    { sql: "stage", direction: "asc", kind: "integer", read: (position) => position.stage },
    { sql: "sub_at", direction: "asc", kind: "timestamp", read: (position) => position.subAt },
    { sql: "sub_seq", direction: "asc", kind: "integer", read: (position) => position.subSeq },
  ],
  compare: compareGraphPositions,
  defaultLimit: 50,
  maxLimit: 200,
};

/** One project's live Sessions after `(completed_at, walk_seq)`, newest first. Parameters: project, at, seq, limit. */
const SESSION_KEYS_SQL = `SELECT s.id, s.project_id, s.completed_at, s.walk_seq FROM sessions s
  WHERE s.project_id = ? AND s.voided_at IS NULL AND (s.completed_at, s.walk_seq) < (?, ?)
  ORDER BY s.completed_at DESC, s.walk_seq DESC LIMIT ?`;
const SESSION_AT_SQL = `SELECT s.id, s.project_id, s.completed_at, s.walk_seq FROM sessions s
  WHERE s.walk_seq = ? AND s.completed_at = ? AND s.voided_at IS NULL`;
/*
 * The anchored reads take the anchor Session IDs as a JSON array and return rows in (list place, index order); only the
 * list place is declared, a declared index order would sort every anchor's rows (see `ANCHORED_LINK_READS`). The
 * after-key applies to every anchor, so a non-sentinel key goes with one anchor only.
 */
const SESSION_BODIES_SQL = `SELECT a.key AS anchor, s.title, s.changed_files_json, s.verification_json
  FROM json_each(?1) a CROSS JOIN ${throughIndex("sqlite_autoindex_sessions_1", "s")} ON s.id = a.value ORDER BY a.rowid`;
const SESSION_KNOWLEDGE_SQL = `SELECT a.key AS anchor, k.id, k.project_id, k.session_id, k.kind, k.title, k.status,
    k.tags_json, k.updated_at, k.walk_seq
  FROM json_each(?1) a CROSS JOIN ${throughIndex("idx_knowledge_session_active", "k")}
  WHERE k.session_id = a.value AND k.status = 'active' AND (k.updated_at, k.walk_seq) < (?2, ?3)
  ORDER BY a.rowid`;
const SESSION_EVIDENCE_SQL = `SELECT a.key AS anchor, e.id, e.session_id, e.project_id, e.kind, e.reference, e.summary,
    e.captured_at, e.walk_seq
  FROM json_each(?1) a CROSS JOIN ${throughIndex("idx_evidence_session_live", "e")}
  WHERE e.session_id = a.value AND e.voided_at IS NULL AND (e.captured_at, e.walk_seq) > (?2, ?3)
  ORDER BY a.rowid`;
/*
 * A Knowledge item belongs to the scope when its own project does; every phase decides by that alone. It is listed
 * once: under its Session when that is a live Session of the scope (the Session phase), else under its project node.
 * The project node lists it when it cites no Session or a voided Session of the scope (the tail, each one exact index
 * range, so every row read is a row the page lists), or a Session outside the scope (the project phase, below). A
 * Session is never deleted while Knowledge cites it (its `session_id` becomes NULL).
 */
/**
 * One project's active Knowledge whose Session lies outside the scope, after `(updated_at, walk_seq)`, newest first.
 * Writes and imports since 1.7 keep a Knowledge item and its Session in one project, but imports of 1.4-1.6 did not
 * check it and `knowledge.session_id` is a single-column key, so in one project's scope such an item is reached by no
 * Session. Deciding it needs each attached item's Session, so over a walk this read examines the scope's attached
 * Knowledge once, as the first page's totals count it (P2-6d): each row in the project's `(status, updated_at,
 * walk_seq)` range, one Session and one project primary-key lookup each, with no sort, so a page stops at its LIMIT.
 * The walk reads the projects one after another (project-major in ID order, newest first inside a project); the cursor
 * keeps the last row listed, whose project `ANCHOR_PROJECT_SQL` reads back, and the place in that project, so a row is
 * examined on one page only: a page costs the rows it lists plus the attached rows it passes, and no page reads again a
 * range an earlier page passed. An all-projects page runs one statement per project it reaches, at most one per tracked
 * project. The scope test reads the Session's own project row, never a list of the scope's projects, so a statement
 * costs the same however many projects are tracked: the all-projects scope is every tracked project
 * (`listTrackedProjects`, read in the same transaction), and a one-project scope is that project. The planner takes the
 * order Session then project in every statistics state, with or without the index hints (the correlated `s.id =
 * k.session_id` drives it); `CROSS JOIN` and the hints only pin it. Parameters: project, scope project ID (empty for
 * all projects), at, seq, limit.
 */
const FOREIGN_KNOWLEDGE_SQL = `SELECT k.id, k.project_id, k.session_id, k.kind, k.title, k.status, k.tags_json,
    k.updated_at, k.walk_seq
  FROM ${throughIndex("idx_knowledge_project_status_updated_walk", "k")}
  WHERE k.project_id = ?1 AND k.status = 'active' AND k.session_id IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM ${throughIndex("sqlite_autoindex_sessions_1", "s")}
        CROSS JOIN ${throughIndex("sqlite_autoindex_projects_1", "p")} ON p.id = s.project_id
      WHERE s.id = k.session_id AND (?2 = '' OR s.project_id = ?2) AND (?2 <> '' OR p.status = 'tracked'))
    AND (k.updated_at, k.walk_seq) < (?3, ?4)
  ORDER BY k.updated_at DESC, k.walk_seq DESC LIMIT ?5`;
/** The project of the Knowledge row a resumed out-of-scope page starts from. Parameter: walk_seq. */
const ANCHOR_PROJECT_SQL = `SELECT k.project_id FROM ${throughIndex("ux_knowledge_walk_seq", "k")} WHERE k.walk_seq = ?`;
/** One project's active Knowledge that cites no Session, after `(updated_at, walk_seq)`, newest first. */
const UNATTACHED_KNOWLEDGE_SQL = `SELECT k.id, k.project_id, k.session_id, k.kind, k.title, k.status, k.tags_json,
    k.updated_at, k.walk_seq
  FROM ${throughIndex("idx_knowledge_project_unattached", "k")}
  WHERE k.project_id = ? AND k.status = 'active' AND k.session_id IS NULL AND (k.updated_at, k.walk_seq) < (?, ?)
  ORDER BY k.updated_at DESC, k.walk_seq DESC LIMIT ?`;
/** One project's voided Sessions before `walk_seq`, newest first. Parameters: project, walk_seq, limit. */
const VOIDED_SESSION_KEYS_SQL = `SELECT s.id, s.project_id, s.completed_at, s.walk_seq
  FROM ${throughIndex("idx_sessions_project_voided_walk", "s")}
  WHERE s.project_id = ? AND s.voided_at IS NOT NULL AND s.walk_seq < ?
  ORDER BY s.walk_seq DESC LIMIT ?`;
const VOIDED_SESSION_AT_SQL = `SELECT s.id, s.project_id, s.completed_at, s.walk_seq FROM sessions s
  WHERE s.walk_seq = ? AND s.voided_at IS NOT NULL`;
/** `[]` for legacy rows whose JSON is malformed or not an array. */
const CHANGED_FILES_ARRAY_SQL = `CASE WHEN json_valid(s.changed_files_json)
    THEN CASE WHEN json_type(s.changed_files_json) = 'array' THEN s.changed_files_json ELSE '[]' END
    ELSE '[]' END`;
const ZERO_TOTALS: GraphNodeTotals = { project: 0, session: 0, knowledge: 0, evidence: 0, file: 0 };

function toValues(position: GraphPosition): CursorValue[] {
  return GRAPH_WALK.columns.map((column) => column.read(position));
}

function newestFirst(a: SessionKey, b: SessionKey): number {
  if (a.completed_at !== b.completed_at) return a.completed_at < b.completed_at ? 1 : -1;
  return b.walk_seq - a.walk_seq;
}

/** Knowledge in its read order, newest first: `(updated_at, walk_seq)` descending. */
function descendingKnowledge(a: Omit<KnowledgeRow, "anchor">, b: Omit<KnowledgeRow, "anchor">): number {
  return a.updated_at !== b.updated_at ? (a.updated_at < b.updated_at ? 1 : -1) : b.walk_seq - a.walk_seq;
}

function newestStampFirst(a: SessionKey, b: SessionKey): number {
  return b.walk_seq - a.walk_seq;
}

/**
 * The rows of an anchored read, one anchor at a time: the next row of the anchor at list place `ordinal`, without
 * taking it. Throws when a row leaves (list place, `order`) order: the walk would silently build a wrong page.
 */
class AnchoredRows<Row extends { anchor: number }> {
  private head: Row | undefined;
  private previous: Row | undefined;
  private ended = false;

  public constructor(
    private readonly rows: Iterator<Row>,
    private readonly order: (a: Row, b: Row) => number,
  ) {}

  public peek(ordinal: number): Row | undefined {
    if (this.head === undefined && !this.ended) {
      const next = this.rows.next();
      if (next.done) this.ended = true;
      else {
        const row = next.value;
        const previous = this.previous;
        if (
          previous !== undefined &&
          (row.anchor < previous.anchor || (row.anchor === previous.anchor && this.order(previous, row) >= 0))
        )
          throw new Error("An anchored graph read left its key order.");
        this.head = row;
        this.previous = row;
      }
    }
    return this.head?.anchor === ordinal ? this.head : undefined;
  }

  public take(): void {
    this.head = undefined;
  }

  public close(): void {
    this.rows.return?.();
  }
}

/** The reads of one batch of Sessions: their bodies, Knowledge, Evidence and links, each one statement. */
interface SessionBatch {
  keys: SessionKey[];
  bodies: AnchoredRows<SessionBody>;
  knowledge: AnchoredRows<KnowledgeRow>;
  evidence: AnchoredRows<EvidenceRow>;
  links: AnchoredLinks;
}

function closeBatch(batch: SessionBatch | undefined): void {
  if (!batch) return;
  batch.bodies.close();
  batch.knowledge.close();
  batch.evidence.close();
  batch.links.close();
}

function verificationStatus(json: string | null): string {
  return parseJson<VerificationSummary | undefined>(json, undefined)?.status ?? "not_supplied";
}

function projectNode(project: ProjectRecord): GraphNode {
  return {
    id: `project:${project.id}`,
    kind: "project",
    label: project.name,
    projectId: project.id,
    metadata: { rootPath: project.rootPath, status: project.status },
  };
}

function knowledgeNode(row: Omit<KnowledgeRow, "anchor">): GraphNode {
  return {
    id: `knowledge:${row.id}`,
    kind: "knowledge",
    label: row.title,
    projectId: row.project_id,
    ...(row.session_id ? { sessionId: row.session_id } : {}),
    metadata: { kind: row.kind, status: row.status, tagsCount: parseJson<string[]>(row.tags_json, []).length },
  };
}

function emptyGraph(nodeLimit: number, edgeLimit: number, sessionLimit: number): RecordedGraphResult {
  return {
    outcome: "graph",
    projects: [],
    nodes: [],
    edges: [],
    totalNodes: 0,
    totalEdges: 0,
    totalNodesByKind: { ...ZERO_TOTALS },
    sourceProjectIds: [],
    sourceSessionIds: [],
    truncation: { nodeLimit, edgeLimit, nodesTruncated: false, edgesTruncated: false },
    pageInfo: { unit: "sessions", phase: "project_knowledge", pageSize: sessionLimit, hasNext: false },
    completeness: COMPLETE,
    pageSessions: [],
  };
}

export class GraphBuilder {
  public constructor(
    private readonly db: DatabaseSync,
    private readonly dependencies: GraphBuilderDependencies,
  ) {}

  public build(options: GraphQuery = {}): GraphQueryResult {
    const result = this.buildRecorded(options);
    if (result.outcome !== "graph") {
      return result;
    }
    const { pageSessions, ...page } = result;
    const edges: GraphEdge[] = page.edges.map((edge) => ({ ...edge, provenance: "recorded" }));
    if (options.includeDerived) {
      const fileNodeIds = new Set(page.nodes.filter((node) => node.kind === "file").map((node) => node.id));
      if (fileNodeIds.size >= 2)
        edges.push(
          ...coChangedEdges(
            pageSessions,
            fileNodeIds,
            Math.max(2, options.coChangeMinSessions ?? DEFAULT_CO_CHANGE_SESSIONS),
          ),
        );
    }
    return { ...page, edges };
  }

  public findPath(query: GraphPathQuery): GraphPathResult {
    if (!query.includeDerived) {
      // Recorded relations are walked straight from the database, so a relay Session older than any display window is found.
      return new GraphPathSearch(this.db, this.dependencies).run(query);
    }
    // Derived co-change edges are computed over the loaded Sessions only, so that mode keeps one bounded page (Phase 2).
    const graph = this.build({
      projectRoot: query.projectRoot,
      projectId: query.projectId,
      includeDerived: query.includeDerived,
      limit: PATH_SEARCH_SESSION_LIMIT,
      pageSize: PATH_SEARCH_LIMITS.maxNodes,
      maxEdges: PATH_SEARCH_LIMITS.maxEdges,
    });
    if (graph.outcome === "invalid_cursor") throw new Error("A first graph page has no cursor to refuse.");
    if (graph.outcome !== "graph") {
      return graph;
    }
    // A negative answer is only "no path exists" when the search saw the whole scoped graph.
    const seenAll = graph.completeness.state === "complete";
    const notSeenAll: Completeness = seenAll
      ? COMPLETE
      : {
          state: "partial",
          reason: "scan_window",
          unresumable: graph.truncation.nodesTruncated
            ? { window: "graph.pathDerived", examined: graph.nodes.length, limit: PATH_SEARCH_LIMITS.maxNodes }
            : { window: "graph.pathDerived", examined: graph.edges.length, limit: PATH_SEARCH_LIMITS.maxEdges },
        };
    const partialReason = "；搜尋只涵蓋最近的紀錄與有限的節點和邊，較早的紀錄可能沒被看到，不能當成兩者沒有關係。";
    const nodeIds = new Set(graph.nodes.map((node) => node.id));
    const missing = [query.from, query.to].filter((id) => !nodeIds.has(id));
    if (missing.length > 0) {
      return {
        outcome: "graph_path",
        found: false,
        steps: [],
        searchedNodes: graph.nodes.length,
        reason: `節點不在搜尋範圍（最多 ${PATH_SEARCH_LIMITS.maxNodes} 個節點）內：${missing.join("、")}${seenAll ? "" : partialReason}`,
        completeness: notSeenAll,
      };
    }
    const steps = shortestPath(graph.nodes, graph.edges, query.from, query.to);
    if (steps) {
      return {
        outcome: "graph_path",
        found: true,
        steps,
        searchedNodes: graph.nodes.length,
        completeness: COMPLETE,
      };
    }
    return {
      outcome: "graph_path",
      found: false,
      steps: [],
      searchedNodes: graph.nodes.length,
      reason: `在已記錄的關係中找不到連結這兩個節點的路徑${seenAll ? "。" : partialReason}`,
      completeness: notSeenAll,
    };
  }

  private buildRecorded(options: GraphQuery): RecordedGraphResult {
    let scopedProject: ProjectRecord | undefined;
    let projectId = options.projectId;
    const sessionLimit = clampLimit(GRAPH_WALK, options.limit);
    // At least three nodes, so a page always holds a project, a Session and one of its relations: the walk never stalls.
    const nodeLimit = Math.min(Math.max(options.pageSize ?? options.maxNodes ?? 180, 3), 500);
    // At least two edges, so a page always holds a Session's `contains` edge and one relation.
    const edgeLimit = Math.min(Math.max(options.maxEdges ?? 360, 2), 1_000);

    if (options.projectRoot) {
      const decision = this.dependencies.checkProjectRoot(options.projectRoot);
      if (!decision.allowed || !decision.project) {
        return {
          outcome: "skipped",
          projectRoot: decision.canonicalRoot,
          projectStatus: decision.projectStatus,
          reason: decision.reason ?? "Project recording is not enabled.",
        };
      }
      if (projectId && projectId !== decision.project.id) {
        return {
          outcome: "skipped",
          projectRoot: decision.canonicalRoot,
          projectStatus: decision.projectStatus,
          reason: "Project scope does not match projectRoot.",
        };
      }
      scopedProject = decision.project;
      projectId = decision.project.id;
    }

    if (projectId) {
      const project = this.dependencies.getProjectById(projectId);
      if (!project) return emptyGraph(nodeLimit, edgeLimit, sessionLimit);
      const decision = this.dependencies.checkProjectById(project.id);
      if (!decision.allowed || !decision.project) {
        return {
          outcome: "skipped",
          projectRoot: decision.canonicalRoot,
          projectStatus: decision.projectStatus,
          reason: decision.reason ?? "Project recording is not enabled.",
        };
      }
      scopedProject = decision.project;
    }

    return runReadTransaction(this.db, () => {
      // ID order, so a write between pages (which moves a project in the newest-updated list) moves no page's place.
      const projects = scopedProject
        ? [scopedProject]
        : this.dependencies.listTrackedProjects().sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      return this.page(options, scopedProject, projects, { sessionLimit, nodeLimit, edgeLimit });
    });
  }

  /**
   * One page of the walk, reading only what the page lists: Session keys through a lazy merge of each project's index,
   * the Sessions' bodies, active Knowledge, live Evidence and links in anchored batches (one statement each per batch),
   * Knowledge without a Session in the scope through a lazy merge of each project's index. Link candidates and tail
   * Knowledge are decided here, one unit each from one meter of `nodeLimit`; when it is spent the page ends `partial`
   * with reason `work_budget` (a page may then be short or empty). Totals are read on the first page only.
   */
  private page(
    options: GraphQuery,
    scopedProject: ProjectRecord | undefined,
    projects: ProjectRecord[],
    limits: { sessionLimit: number; nodeLimit: number; edgeLimit: number },
  ): RecordedGraphResult {
    const { sessionLimit, nodeLimit, edgeLimit } = limits;
    const scope: KeysetScope = { databaseId: readDatabaseId(this.db) };
    const filter: KeysetFilter = { projectId: scopedProject?.id ?? "" };
    let from: GraphPosition | undefined;
    if (options.cursor !== undefined) {
      const values = readKeysetCursor(GRAPH_WALK, options.cursor, { filter }, scope);
      if ("outcome" in values) return { outcome: "invalid_cursor", reason: values.reason };
      const [phase, projectOffset, at, seq, stage, subAt, subSeq] = values as [
        number,
        number,
        string,
        number,
        number,
        string,
        number,
      ];
      from = { phase, projectOffset, at, seq, stage, subAt, subSeq };
    }

    const projectIds = new Set(projects.map((project) => project.id));
    const projectById = new Map(projects.map((project) => [project.id, project]));
    const meter: ReadMeter = { remaining: nodeLimit };
    const nodes: GraphNode[] = [];
    const edges: RecordedEdge[] = [];
    const linkEdges: RecordedEdge[] = [];
    const nodeIds = new Set<string>();
    const edgeIds = new Set<string>();
    const sourceSessionIds: string[] = [];
    const pageSessions: PageSession[] = [];
    let nodesCut = false;
    let edgesCut = false;
    let position: GraphPosition = from ?? START;
    let cut: PartialReason | undefined;
    let phase = position.phase;

    const addNode = (node: GraphNode): boolean => {
      if (nodeIds.has(node.id)) return true;
      if (nodes.length >= nodeLimit) {
        nodesCut = true;
        return false;
      }
      nodeIds.add(node.id);
      nodes.push(node);
      return true;
    };
    const edgeRoom = (): boolean => {
      if (edges.length < edgeLimit) return true;
      edgesCut = true;
      return false;
    };
    const addEdge = (edge: RecordedEdge): void => {
      if (edgeIds.has(edge.id) || !nodeIds.has(edge.from) || !nodeIds.has(edge.to)) return;
      edgeIds.add(edge.id);
      edges.push(edge);
    };
    // A project node is added for a Session or Knowledge item only while one more node still fits after it.
    const addProjectContext = (id: string): void => {
      const project = projectById.get(id);
      if (!project || nodeIds.has(`project:${id}`) || nodes.length >= nodeLimit - 1) return;
      addNode(projectNode(project));
    };
    const addKnowledge = (row: Omit<KnowledgeRow, "anchor">, parentId: string): boolean => {
      if (!edgeRoom() || !addNode(knowledgeNode(row))) return false;
      addEdge({
        id: `has-knowledge:${parentId}:${row.id}`,
        from: parentId,
        to: `knowledge:${row.id}`,
        kind: "has_knowledge",
      });
      return true;
    };

    /** Adds `row` under its project node; false when the page has no room for it (the page then ends). */
    const addUnderProject = (row: Omit<KnowledgeRow, "anchor">): boolean => {
      addProjectContext(row.project_id);
      if (!nodeIds.has(`project:${row.project_id}`)) {
        nodesCut = true;
        cut = "page_limit";
        return false;
      }
      if (!addKnowledge(row, `project:${row.project_id}`)) {
        cut = "page_limit";
        return false;
      }
      return true;
    };

    if (phase === PROJECTS) {
      const resumed = position.projectOffset >= FOREIGN_STEP;
      let offset = resumed ? projects.length : Math.min(position.projectOffset, projects.length);
      while (offset < projects.length && addNode(projectNode(projects[offset]!))) offset += 1;
      if (offset < projects.length) {
        position = { ...START, projectOffset: offset };
        cut = "page_limit";
      } else {
        // One project at a time in ID order, so a project's range is read on one page only and a write between pages
        // (which reorders the tracked list) moves nothing. A resumed page finds its project from the anchor row, never
        // from a place in a list that may have grown or shrunk since.
        const byId = projects.map((project) => project.id);
        const scope = scopedProject?.id ?? "";
        let count = resumed ? position.projectOffset - FOREIGN_STEP : 0;
        let at = NEWEST;
        let seq = LAST;
        let current: string | undefined;
        let j = 0;
        if (!resumed) position = { ...START, projectOffset: FOREIGN_STEP };
        else if (position.seq !== LAST) {
          current = scopedProject?.id ?? this.anchorProject(position.seq);
          // Knowledge is deleted only with its project: the walk cannot tell what it passed, so it starts again.
          if (current === undefined) return { outcome: "invalid_cursor", reason: "anchor_deleted" };
          while (j < byId.length && byId[j]! < current) j += 1;
          if (byId[j] === current)
            [at, seq] = [position.at, position.stage === FOREIGN_FROM ? position.seq + 1 : position.seq];
        }
        for (; j < byId.length && !cut; j += 1) {
          const rows = this.db
            .prepare(FOREIGN_KNOWLEDGE_SQL)
            .iterate(byId[j]!, scope, at, seq, nodeLimit - nodes.length + 1) as Iterable<UnattachedKnowledgeRow>;
          for (const row of rows) {
            const place = { ...START, projectOffset: FOREIGN_STEP + count, at: row.updated_at, seq: row.walk_seq };
            if (!addUnderProject(row)) {
              // A page that ends on a project's first row starts the next page at that row, not after the last one.
              if (row.project_id !== current)
                position = { ...place, projectOffset: place.projectOffset + 1, stage: FOREIGN_FROM };
              break;
            }
            if (current !== undefined && row.project_id !== current) count += 1;
            current = row.project_id;
            position = { ...place, projectOffset: FOREIGN_STEP + count };
          }
          [at, seq] = [NEWEST, LAST];
        }
        if (!cut) {
          phase = SESSIONS;
          position = { ...START, phase: SESSIONS };
        }
      }
    }

    /**
     * Walks Session `key`, the anchor at `ordinal` of `batch`, from `stage` after `(subAt, subSeq)` (`DONE`: a Session
     * not started). False when the page ended inside it; `position` then names where the next page resumes. A Session
     * starts only on a page that holds its project node, and the cursor moves inside it only once something of it was
     * sent or a link candidate was decided: otherwise the next page starts it again.
     */
    const walkSession = (
      key: SessionKey,
      batch: SessionBatch,
      ordinal: number,
      start: Pick<GraphPosition, "stage" | "subAt" | "subSeq">,
    ): boolean => {
      const here = (stage: number, subAt: string, subSeq: number): GraphPosition => ({
        phase: SESSIONS,
        projectOffset: 0,
        at: key.completed_at,
        seq: key.walk_seq,
        stage,
        subAt,
        subSeq,
      });
      const fresh = start.stage === DONE;
      const body = batch.bodies.peek(ordinal)!;
      batch.bodies.take();
      const files = parseChangedFiles(body.changed_files_json);
      const sessionNodeId = `session:${key.id}`;
      addProjectContext(key.project_id);
      if (fresh && !edgeRoom()) return ((cut = "page_limit"), false);
      if (fresh && !nodeIds.has(`project:${key.project_id}`)) {
        nodesCut = true;
        return ((cut = "page_limit"), false);
      }
      let touched = !fresh;
      const stopInside = (stage: number, subAt: string, subSeq: number, reason: PartialReason): false => {
        if (touched) position = here(stage, subAt, subSeq);
        cut = reason;
        return false;
      };
      if (
        !addNode({
          id: sessionNodeId,
          kind: "session",
          label: body.title,
          projectId: key.project_id,
          sessionId: key.id,
          metadata: {
            completedAt: key.completed_at,
            changedFilesCount: files.length,
            verification: verificationStatus(body.verification_json),
          },
        })
      )
        return ((cut = "page_limit"), false);
      if (fresh)
        addEdge({
          id: `contains:${key.project_id}:${key.id}`,
          from: `project:${key.project_id}`,
          to: sessionNodeId,
          kind: "contains",
        });
      if (!sourceSessionIds.includes(key.id)) {
        sourceSessionIds.push(key.id);
        pageSessions.push({ projectId: key.project_id, changedFiles: files });
      }
      let { stage, subAt, subSeq } = fresh ? { stage: FILES, subAt: OLDEST, subSeq: 0 } : start;

      if (stage === FILES) {
        for (let index = subSeq; index < files.length; index += 1) {
          const file = files[index]!;
          const fileNodeId = `file:${key.project_id}:${file}`;
          if (
            !edgeRoom() ||
            !addNode({ id: fileNodeId, kind: "file", label: file, projectId: key.project_id, metadata: { path: file } })
          )
            return stopInside(FILES, OLDEST, index, "page_limit");
          touched = true;
          addEdge({ id: `changed-file:${key.id}:${file}`, from: sessionNodeId, to: fileNodeId, kind: "changed_file" });
        }
        [stage, subAt, subSeq] = [KNOWLEDGE, NEWEST, LAST];
      }
      if (stage === KNOWLEDGE) {
        for (let row = batch.knowledge.peek(ordinal); row; row = batch.knowledge.peek(ordinal)) {
          // A Knowledge item of a project outside the scope is passed over (a project's Knowledge cites its own Sessions).
          if (projectIds.has(row.project_id)) {
            if (!addKnowledge(row, sessionNodeId)) return stopInside(KNOWLEDGE, subAt, subSeq, "page_limit");
            touched = true;
          }
          batch.knowledge.take();
          [subAt, subSeq] = [row.updated_at, row.walk_seq];
        }
        [stage, subAt, subSeq] = [EVIDENCE, OLDEST, 0];
      }
      if (stage === EVIDENCE) {
        for (let row = batch.evidence.peek(ordinal); row; row = batch.evidence.peek(ordinal)) {
          const evidenceNodeId = `evidence:${row.id}`;
          if (
            !edgeRoom() ||
            !addNode({
              id: evidenceNodeId,
              kind: "evidence",
              label: `${row.kind}: ${truncateText(row.summary ?? row.reference, 120)}`,
              projectId: row.project_id,
              sessionId: row.session_id,
              metadata: { kind: row.kind, reference: row.reference, capturedAt: row.captured_at },
            })
          )
            return stopInside(EVIDENCE, subAt, subSeq, "page_limit");
          touched = true;
          addEdge({
            id: `has-evidence:${row.session_id}:${row.id}`,
            from: sessionNodeId,
            to: evidenceNodeId,
            kind: "has_evidence",
          });
          batch.evidence.take();
          [subAt, subSeq] = [row.captured_at, row.walk_seq];
        }
        // Links resume on the link's walk_seq alone.
        subSeq = 0;
      }
      // Every live link of the Session, either way, whose other Session is live in the scope. Link edges are not part
      // of the edge limit; each candidate decided costs one from the meter.
      const mine = (): AnchoredLinkCandidate | undefined => {
        const row = batch.links.peek();
        return row !== undefined && row.anchor === ordinal ? row : undefined;
      };
      for (let row = mine(); row; row = mine()) {
        if (meter.remaining <= 0) {
          touched = true;
          return stopInside(LINKS, OLDEST, subSeq, "work_budget");
        }
        batch.links.take();
        meter.remaining -= 1;
        subSeq = row.walk_seq;
        if (
          row.other_id === null ||
          row.voided_at !== null ||
          row.project_id === null ||
          !projectIds.has(row.project_id)
        )
          continue;
        const [sessionId, relatedId] = row.direction === 0 ? [key.id, row.other_id] : [row.other_id, key.id];
        const id = `session_link:${sessionId}:${relatedId}`;
        if (!edgeIds.has(id)) {
          edgeIds.add(id);
          linkEdges.push({ id, from: `session:${relatedId}`, to: `session:${sessionId}`, kind: "session_link" });
        }
      }
      return true;
    };

    const openBatch = (keys: SessionKey[], start?: GraphPosition): SessionBatch => {
      const ids = JSON.stringify(keys.map((key) => key.id));
      const knowledgeAfter: SQLInputValue[] = start?.stage === KNOWLEDGE ? [start.subAt, start.subSeq] : [NEWEST, LAST];
      const evidenceAfter: SQLInputValue[] = start?.stage === EVIDENCE ? [start.subAt, start.subSeq] : [OLDEST, 0];
      const linksAfter = start?.stage === LINKS ? start.subSeq : 0;
      return {
        keys,
        bodies: new AnchoredRows(this.db.prepare(SESSION_BODIES_SQL).iterate(ids) as Iterator<SessionBody>, () => -1),
        knowledge: new AnchoredRows(
          this.db.prepare(SESSION_KNOWLEDGE_SQL).iterate(ids, ...knowledgeAfter) as Iterator<KnowledgeRow>,
          descendingKnowledge,
        ),
        evidence: new AnchoredRows(
          this.db.prepare(SESSION_EVIDENCE_SQL).iterate(ids, ...evidenceAfter) as Iterator<EvidenceRow>,
          (a, b) =>
            a.captured_at !== b.captured_at ? (a.captured_at < b.captured_at ? -1 : 1) : a.walk_seq - b.walk_seq,
        ),
        links: anchoredLinkCandidates(
          this.db,
          keys.map((key) => key.id),
          linksAfter,
          meter.remaining + 1,
        ),
      };
    };

    if (phase === SESSIONS && !cut) {
      let count = 0;
      let open = true;
      // A cursor inside a Session first finishes it, when it is still a live Session of the scope at the same place.
      if (position.stage < DONE) {
        const anchor = this.db.prepare(SESSION_AT_SQL).get(position.seq, position.at) as SessionKey | undefined;
        if (anchor && projectIds.has(anchor.project_id)) {
          const batch = openBatch([anchor], position);
          try {
            open = walkSession(anchor, batch, 0, position);
          } finally {
            closeBatch(batch);
          }
          if (open) count += 1;
        }
        if (open) position = { ...position, stage: DONE, subAt: OLDEST, subSeq: 0 };
      }
      if (open) {
        const room = Math.max(0, Math.min(sessionLimit - count, nodeLimit - nodes.length));
        const sources = projects.map(
          (project) =>
            this.db
              .prepare(SESSION_KEYS_SQL)
              .iterate(project.id, position.at, position.seq, room + 1) as Iterator<SessionKey>,
        );
        const keys = mergedInKeyOrder(sources, newestFirst);
        let batch: SessionBatch | undefined;
        let ordinal = 0;
        let batchSize = FIRST_BATCH;
        let ended = true;
        try {
          for (let next = keys.next(); !next.done; next = keys.next()) {
            const key = next.value;
            if (count >= sessionLimit || nodes.length >= nodeLimit) {
              // The look-ahead key: a Session remains.
              if (nodes.length >= nodeLimit) nodesCut = true;
              cut = "page_limit";
              ended = false;
              break;
            }
            if (batch === undefined || ordinal >= batch.keys.length) {
              closeBatch(batch);
              const size = Math.min(batchSize, sessionLimit - count, nodeLimit - nodes.length);
              const batchKeys = [key];
              while (batchKeys.length < size) {
                const more = keys.next();
                if (more.done) break;
                batchKeys.push(more.value);
              }
              batch = openBatch(batchKeys);
              ordinal = 0;
              batchSize *= 2;
            }
            const current = batch.keys[ordinal]!;
            if (!walkSession(current, batch, ordinal, { stage: DONE, subAt: OLDEST, subSeq: 0 })) {
              ended = false;
              break;
            }
            position = { ...START, phase: SESSIONS, at: current.completed_at, seq: current.walk_seq };
            count += 1;
            ordinal += 1;
            // Keys already taken into the batch are walked before the merge is asked for another.
            while (batch.keys.length > ordinal && ended) {
              if (count >= sessionLimit || nodes.length >= nodeLimit) {
                if (nodes.length >= nodeLimit) nodesCut = true;
                cut = "page_limit";
                ended = false;
                break;
              }
              const queued = batch.keys[ordinal]!;
              if (!walkSession(queued, batch, ordinal, { stage: DONE, subAt: OLDEST, subSeq: 0 })) {
                ended = false;
                break;
              }
              position = { ...START, phase: SESSIONS, at: queued.completed_at, seq: queued.walk_seq };
              count += 1;
              ordinal += 1;
            }
            if (!ended) break;
          }
        } finally {
          closeBatch(batch);
          keys.return();
        }
        if (ended) {
          phase = PROJECT_KNOWLEDGE;
          position = { ...START, phase: PROJECT_KNOWLEDGE };
        }
      }
    }

    if (phase === PROJECT_KNOWLEDGE && !cut) {
      // Knowledge that cites no Session, newest first: every row read is listed, or is the one look-ahead row.
      const room = nodeLimit - nodes.length;
      const sources = projects.map(
        (project) =>
          this.db
            .prepare(UNATTACHED_KNOWLEDGE_SQL)
            .iterate(project.id, position.at, position.seq, room + 1) as Iterator<UnattachedKnowledgeRow>,
      );
      const stream = mergedInKeyOrder(sources, descendingKnowledge);
      let ended = true;
      try {
        for (let next = stream.next(); !next.done; next = stream.next()) {
          const row = next.value;
          if (!addUnderProject(row)) {
            ended = false;
            break;
          }
          position = { ...START, phase: PROJECT_KNOWLEDGE, at: row.updated_at, seq: row.walk_seq };
        }
      } finally {
        stream.return();
      }
      if (ended) {
        phase = VOIDED_KNOWLEDGE;
        position = { ...START, phase: VOIDED_KNOWLEDGE };
      }
    }

    if (phase === VOIDED_KNOWLEDGE && !cut) {
      // Knowledge still active under a voided Session, one voided Session after another. A voided Session with no such
      // Knowledge lists nothing, so each voided Session decided costs one from the meter: a page reads at most the
      // meter's voided Sessions, and only voided Sessions without Knowledge can make a page list nothing.
      const here = (key: SessionKey, stage: number, subAt: string, subSeq: number): GraphPosition => ({
        ...START,
        phase: VOIDED_KNOWLEDGE,
        seq: key.walk_seq,
        stage,
        subAt,
        subSeq,
      });
      /** Lists the active Knowledge of `key`, the anchor at `ordinal` of `knowledge`; false when the page ends inside. */
      const walkVoided = (key: SessionKey, knowledge: AnchoredRows<KnowledgeRow>, ordinal: number): boolean => {
        for (let row = knowledge.peek(ordinal); row; row = knowledge.peek(ordinal)) {
          // The same scope rule as the Session phase: Knowledge of a project outside the scope is passed over.
          if (projectIds.has(row.project_id) && !addUnderProject(row)) return false;
          knowledge.take();
          position = here(key, KNOWLEDGE, row.updated_at, row.walk_seq);
        }
        position = here(key, DONE, OLDEST, 0);
        return true;
      };
      const knowledgeOf = (keys: readonly SessionKey[], after: readonly SQLInputValue[]) =>
        new AnchoredRows(
          this.db
            .prepare(SESSION_KNOWLEDGE_SQL)
            .iterate(JSON.stringify(keys.map((key) => key.id)), ...after) as Iterator<KnowledgeRow>,
          descendingKnowledge,
        );
      let open = true;
      // A cursor inside a voided Session first finishes it, when it is still voided and in the scope.
      if (position.stage === KNOWLEDGE) {
        const anchor = this.db.prepare(VOIDED_SESSION_AT_SQL).get(position.seq) as SessionKey | undefined;
        if (anchor && projectIds.has(anchor.project_id)) {
          meter.remaining -= 1;
          const knowledge = knowledgeOf([anchor], [position.subAt, position.subSeq]);
          try {
            open = walkVoided(anchor, knowledge, 0);
          } finally {
            knowledge.close();
          }
        }
        if (open) position = { ...position, stage: DONE, subAt: OLDEST, subSeq: 0 };
      }
      if (open) {
        const sources = projects.map(
          (project) =>
            this.db
              .prepare(VOIDED_SESSION_KEYS_SQL)
              .iterate(project.id, position.seq, Math.max(0, meter.remaining) + 1) as Iterator<SessionKey>,
        );
        const keys = mergedInKeyOrder(sources, newestStampFirst);
        let batch: { keys: SessionKey[]; knowledge: AnchoredRows<KnowledgeRow> } | undefined;
        let ordinal = 0;
        let batchSize = FIRST_BATCH;
        try {
          for (;;) {
            if (batch === undefined || ordinal >= batch.keys.length) {
              batch?.knowledge.close();
              batch = undefined;
              // A spent meter only asks whether a voided Session remains; it opens no Knowledge read for it.
              if (meter.remaining <= 0) {
                if (!keys.next().done) cut = "work_budget";
                break;
              }
              const batchKeys: SessionKey[] = [];
              while (batchKeys.length < Math.min(batchSize, meter.remaining)) {
                const next = keys.next();
                if (next.done) break;
                batchKeys.push(next.value);
              }
              if (batchKeys.length === 0) break;
              batch = { keys: batchKeys, knowledge: knowledgeOf(batchKeys, [NEWEST, LAST]) };
              ordinal = 0;
              batchSize *= 2;
            }
            // A batch holds no more keys than the meter has left: each key costs one.
            meter.remaining -= 1;
            if (!walkVoided(batch.keys[ordinal]!, batch.knowledge, ordinal)) break;
            ordinal += 1;
          }
        } finally {
          batch?.knowledge.close();
          keys.return();
        }
      }
    }

    const hasNext = cut !== undefined;
    const nextCursor = hasNext
      ? resumeCursor(GRAPH_WALK, position, from ? toValues(from) : undefined, { filter }, scope)
      : undefined;
    const completeness: Completeness =
      cut !== undefined && nextCursor !== undefined ? { state: "partial", reason: cut, nextCursor } : COMPLETE;
    const totals = from === undefined ? this.totals(projects, scopedProject !== undefined) : undefined;
    return {
      outcome: "graph",
      project: scopedProject,
      projects,
      nodes,
      edges: [...edges, ...linkEdges],
      ...(totals ?? {}),
      sourceProjectIds: projects.map((project) => project.id),
      sourceSessionIds,
      truncation: {
        nodeLimit,
        edgeLimit,
        nodesTruncated: hasNext && (nodesCut || !edgesCut),
        edgesTruncated: hasNext && edgesCut,
      },
      pageInfo: {
        unit: "sessions",
        phase: PHASE_NAMES[hasNext ? position.phase : phase]!,
        pageSize: sessionLimit,
        hasNext,
      },
      completeness,
      ...(options.cursor !== undefined ? { cursor: options.cursor } : {}),
      ...(nextCursor ? { nextCursor } : {}),
      pageSessions,
    };
  }

  /** The project of the Knowledge row stamped `walkSeq` (one seek in its unique index); undefined once it is deleted. */
  private anchorProject(walkSeq: number): string | undefined {
    const row = this.db.prepare(ANCHOR_PROJECT_SQL).get(walkSeq) as { project_id: string } | undefined;
    return row?.project_id;
  }

  /** Counts over the whole scope, each one aggregate row; nothing is counted from listed rows. */
  private totals(
    projects: readonly ProjectRecord[],
    scoped: boolean,
  ): Pick<GraphResult, "totalNodes" | "totalEdges" | "totalNodesByKind"> {
    if (projects.length === 0) return { totalNodes: 0, totalEdges: 0, totalNodesByKind: { ...ZERO_TOTALS } };
    const scopeSql = scoped ? "AND p.id = ?1" : "";
    const parameters = scoped ? [projects[0]!.id] : [];
    const sessionScope = `FROM sessions s JOIN projects p ON p.id = s.project_id
      WHERE p.status = 'tracked' AND s.voided_at IS NULL ${scopeSql}`;
    const sessions = this.db
      .prepare(
        `SELECT COUNT(*) AS count, COALESCE(SUM(json_array_length(${CHANGED_FILES_ARRAY_SQL})), 0) AS files ${sessionScope}`,
      )
      .get(...parameters) as { count: number; files: number };
    const count = (sql: string) => (this.db.prepare(sql).get(...parameters) as { count: number }).count;
    const files = count(`SELECT COUNT(*) AS count FROM (
        SELECT DISTINCT s.project_id, f.value ${sessionScope.replace("WHERE", `, json_each(${CHANGED_FILES_ARRAY_SQL}) f WHERE`)}
      )`);
    const knowledge = count(`SELECT COUNT(*) AS count FROM knowledge k JOIN projects p ON p.id = k.project_id
      WHERE p.status = 'tracked' AND k.status = 'active' ${scopeSql}`);
    const evidence = count(`SELECT COUNT(*) AS count FROM evidence e JOIN sessions s ON s.id = e.session_id
      JOIN projects p ON p.id = s.project_id
      WHERE p.status = 'tracked' AND s.voided_at IS NULL AND e.voided_at IS NULL ${scopeSql}`);
    // Driven from the scope's live Sessions through the live-link index; CROSS JOIN keeps that order.
    const links = count(`SELECT COUNT(*) AS count FROM projects p
      CROSS JOIN sessions s ON s.project_id = p.id AND s.voided_at IS NULL
      CROSS JOIN session_links l ON l.session_id = s.id AND l.removed_at IS NULL
      CROSS JOIN sessions o ON o.id = l.related_session_id AND o.voided_at IS NULL
      CROSS JOIN projects q ON q.id = o.project_id AND q.status = 'tracked' ${scoped ? "AND q.id = ?1" : ""}
      WHERE p.status = 'tracked' ${scopeSql}`);
    return {
      totalNodes: projects.length + sessions.count + files + knowledge + evidence,
      totalEdges: links + sessions.count + sessions.files + knowledge + evidence,
      totalNodesByKind: { project: projects.length, session: sessions.count, knowledge, evidence, file: files },
    };
  }
}
