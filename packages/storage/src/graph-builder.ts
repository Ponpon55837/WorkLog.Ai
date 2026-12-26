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
import { coChangedEdges, MAX_DERIVED_EDGES, shortestPath } from "./graph-derivation.js";
import { GraphPathSearch } from "./graph-path-search.js";
import { forkMarks } from "./knowledge-forks.js";
import type { CursorValue } from "./query/cursor-codec.js";
import {
  changedFileEdge,
  CHANGED_FILE_EDGE_COUNT_SQL,
  fileNode,
  fileNodeCountSql,
  sessionFiles,
} from "./query/graph-files.js";
import {
  clampLimit,
  mergedInKeyOrder,
  keysetScope,
  readKeysetCursor,
  resumeCursor,
  type KeysetFilter,
  type KeysetScope,
  type KeysetSpec,
} from "./query/keyset.js";
import {
  anchoredLinkCandidates,
  liveLinkCountSql,
  type AnchoredLinkCandidate,
  type AnchoredLinks,
  type ReadMeter,
} from "./query/link-candidates.js";
import { PAGE_ANCHORS, withPageAnchors, type PageAnchors } from "./query/page-anchors.js";
import { byIdList, idListJson } from "./query/single-candidate.js";
import { parseJson } from "./session-record-codecs.js";
import { runReadTransaction } from "./sqlite-transaction.js";
import { projectAsAsked, refusal } from "./policy-helper.js";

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
 * A place in the walk. `phase` 0 lists project nodes in ID order (`projectOffset` is the next project's place in that
 * order). 1 walks Sessions newest first by `(at, seq)` = `(completed_at, walk_seq)`, 2 walks voided Sessions by `seq` =
 * `walk_seq` descending for the Knowledge still active under them, 3 walks Knowledge without a Session newest first by
 * `(at, seq)` = `(updated_at, walk_seq)`. A Session voided or deleted between pages moves its Knowledge to a later step
 * (2 or 3), never to one already passed.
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
const VOIDED_KNOWLEDGE = 2;
const PROJECT_KNOWLEDGE = 3;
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
const SESSION_KEYS_SQL = `SELECT s.id, s.project_id, s.completed_at, s.walk_seq
  FROM ${throughIndex("idx_sessions_project_voided_completed", "s")}
  WHERE s.project_id = ? AND s.voided_at IS NULL AND (s.completed_at, s.walk_seq) < (?, ?)
  ORDER BY s.completed_at DESC, s.walk_seq DESC LIMIT ?`;
const SESSION_AT_SQL = `SELECT s.id, s.project_id, s.completed_at, s.walk_seq
  FROM ${throughIndex("ux_sessions_walk_seq", "s")}
  WHERE s.walk_seq = ? AND s.completed_at = ? AND s.voided_at IS NULL`;
/*
 * The anchored reads read a batch's anchor list (`withPageAnchors`, the same list as the batch's link read) in (list
 * place, index order), declared in full: the list is the outer loop, one row per place, so SQLite joins each anchor's
 * index range in its order without a temporary B-tree, whatever plan it picks. The list's own `after` is the links'
 * resume point; the Knowledge and Evidence after-keys are pairs, bound as parameters for every anchor, so a non-sentinel
 * key goes with one anchor only.
 */
const SESSION_BODIES_SQL = `SELECT a.pos AS anchor, s.title, s.changed_files_json, s.verification_json
  FROM ${PAGE_ANCHORS} a CROSS JOIN ${throughIndex("sqlite_autoindex_sessions_1", "s")} ON s.id = a.id ORDER BY a.pos`;
const SESSION_KNOWLEDGE_SQL = `SELECT a.pos AS anchor, k.id, k.project_id, k.session_id, k.kind, k.title, k.status,
    k.tags_json, k.updated_at, k.walk_seq
  FROM ${PAGE_ANCHORS} a CROSS JOIN ${throughIndex("idx_knowledge_session_active", "k")}
  WHERE k.session_id = a.id AND k.status = 'active' AND (k.updated_at, k.walk_seq) < (?, ?)
  ORDER BY a.pos, k.updated_at DESC, k.walk_seq DESC`;
const SESSION_EVIDENCE_SQL = `SELECT a.pos AS anchor, e.id, e.session_id, e.project_id, e.kind, e.reference, e.summary,
    e.captured_at, e.walk_seq
  FROM ${PAGE_ANCHORS} a CROSS JOIN ${throughIndex("idx_evidence_session_live", "e")}
  WHERE e.session_id = a.id AND e.voided_at IS NULL AND (e.captured_at, e.walk_seq) > (?, ?)
  ORDER BY a.pos, e.captured_at, e.walk_seq`;
/*
 * A Knowledge item belongs to the scope when its own project does, and cites a Session of its own project or none (a
 * trigger holds that since migration 61). It is listed once: under its Session when that Session is live (the Session
 * phase), else under its project node, after the Sessions: under a voided Session, then citing no Session (each one
 * exact index range, so every row read is a row the page lists). A Session is never deleted while Knowledge cites it
 * (its `session_id` becomes NULL).
 */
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
const VOIDED_SESSION_AT_SQL = `SELECT s.id, s.project_id, s.completed_at, s.walk_seq
  FROM ${throughIndex("ux_sessions_walk_seq", "s")}
  WHERE s.walk_seq = ? AND s.voided_at IS NOT NULL`;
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
 * taking it. The read declares its (list place, key) order; its anchor list's scope closes it.
 */
class AnchoredRows<Row extends { anchor: number }> {
  private head: Row | undefined;
  private ended = false;

  public constructor(private readonly rows: Iterator<Row>) {}

  public peek(ordinal: number): Row | undefined {
    if (this.head === undefined && !this.ended) {
      const next = this.rows.next();
      if (next.done) this.ended = true;
      else this.head = next.value;
    }
    return this.head?.anchor === ordinal ? this.head : undefined;
  }

  public take(): void {
    this.head = undefined;
  }
}

/** The reads of one batch of Sessions over its anchor list: their bodies, Knowledge, Evidence and links. */
interface SessionBatch {
  bodies: AnchoredRows<SessionBody>;
  knowledge: AnchoredRows<KnowledgeRow>;
  evidence: AnchoredRows<EvidenceRow>;
  links: AnchoredLinks;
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

/** Marks the Knowledge nodes on an undecided fork, in one read for the list. */
function withForkMarks(db: DatabaseSync, nodes: readonly GraphNode[]): GraphNode[] {
  const marks = forkMarks(
    db,
    nodes.flatMap(({ id, kind }) => (kind === "knowledge" ? [id.slice("knowledge:".length)] : [])),
  );
  if (marks.size === 0) return [...nodes];
  return nodes.map((node) =>
    node.kind === "knowledge" && marks.has(node.id.slice("knowledge:".length))
      ? { ...node, metadata: { ...node.metadata, forked: true } }
      : node,
  );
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
    return this.buildWithDerived(options, MAX_DERIVED_EDGES);
  }

  private buildWithDerived(options: GraphQuery, derivedLimit: number | undefined): GraphQueryResult {
    const result = this.buildRecorded(options);
    if (result.outcome !== "graph") {
      return result;
    }
    const { pageSessions, ...recorded } = result;
    const page = { ...recorded, nodes: withForkMarks(this.db, recorded.nodes) };
    const edges: GraphEdge[] = page.edges.map((edge) => ({ ...edge, provenance: "recorded" }));
    if (options.includeDerived) {
      const fileNodeIds = new Set(page.nodes.filter((node) => node.kind === "file").map((node) => node.id));
      if (fileNodeIds.size >= 2)
        edges.push(
          ...coChangedEdges(
            pageSessions,
            fileNodeIds,
            Math.max(2, options.coChangeMinSessions ?? DEFAULT_CO_CHANGE_SESSIONS),
            derivedLimit,
          ),
        );
    }
    return { ...page, edges };
  }

  public findPath(query: GraphPathQuery): GraphPathResult {
    if (!query.includeDerived) {
      // Recorded relations are walked straight from the database, so a relay Session older than any display window is found.
      const found = new GraphPathSearch(this.db, this.dependencies).run(query);
      if (found.outcome !== "graph_path" || !found.found) return found;
      const ends = withForkMarks(
        this.db,
        found.steps.flatMap(({ from, to }) => [from, to]),
      );
      return {
        ...found,
        steps: found.steps.map((step, index) => ({ ...step, from: ends[2 * index]!, to: ends[2 * index + 1]! })),
      };
    }
    // Derived co-change edges are computed over the loaded Sessions only, so that mode keeps one bounded page (Phase 2).
    // Every derived edge of the page is walked: the display limit would hide a path and still answer `complete`.
    const graph = this.buildWithDerived(
      {
        projectRoot: query.projectRoot,
        projectId: query.projectId,
        includeDerived: query.includeDerived,
        limit: PATH_SEARCH_SESSION_LIMIT,
        pageSize: PATH_SEARCH_LIMITS.maxNodes,
        maxEdges: PATH_SEARCH_LIMITS.maxEdges,
      },
      undefined,
    );
    if (graph.outcome === "invalid_cursor") throw new Error("A first graph page has no cursor to refuse.");
    if (graph.outcome !== "graph") {
      return graph;
    }
    // "No path exists" and "this path is the shortest" both hold only when the search saw the whole scoped graph.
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
        ...(seenAll
          ? {}
          : { reason: "這條路徑存在，但搜尋只涵蓋最近的紀錄與有限的節點和邊；可能有更短的路徑，請縮小專案範圍再查。" }),
        completeness: notSeenAll,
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
    let asked: PolicyDecision | undefined;
    const sessionLimit = clampLimit(GRAPH_WALK, options.limit);
    // At least three nodes, so a page always holds a project, a Session and one of its relations: the walk never stalls.
    const nodeLimit = Math.min(Math.max(options.pageSize ?? options.maxNodes ?? 180, 3), 500);
    // At least two edges, so a page always holds a Session's `contains` edge and one relation.
    const edgeLimit = Math.min(Math.max(options.maxEdges ?? 360, 2), 1_000);

    if (options.projectRoot) {
      const decision = this.dependencies.checkProjectRoot(options.projectRoot);
      if (!decision.allowed || !decision.project) {
        return refusal(decision, { projectRoot: decision.canonicalRoot });
      }
      if (projectId && projectId !== decision.project.id) {
        return refusal(
          { projectStatus: decision.projectStatus, reason: "Project scope does not match projectRoot." },
          { projectRoot: decision.canonicalRoot },
        );
      }
      asked = decision;
      projectId = decision.project.id;
    }

    if (projectId) {
      const project = this.dependencies.getProjectById(projectId);
      if (!project) return emptyGraph(nodeLimit, edgeLimit, sessionLimit);
      const decision = this.dependencies.checkProjectById(project.id);
      if (!decision.allowed || !decision.project) {
        return refusal(decision, { projectRoot: decision.canonicalRoot });
      }
      scopedProject = asked ? projectAsAsked(decision.project, asked) : decision.project;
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
   * Knowledge without a live Session through a lazy merge of each project's index. Link candidates and tail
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
    const scope: KeysetScope = keysetScope(this.db);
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
      let offset = Math.min(position.projectOffset, projects.length);
      while (offset < projects.length && addNode(projectNode(projects[offset]!))) offset += 1;
      if (offset < projects.length) {
        position = { ...START, projectOffset: offset };
        cut = "page_limit";
      } else {
        phase = SESSIONS;
        position = { ...START, phase: SESSIONS };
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
      const files = sessionFiles(body);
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
          if (!edgeRoom() || !addNode(fileNode(key.project_id, file)))
            return stopInside(FILES, OLDEST, index, "page_limit");
          touched = true;
          addEdge(changedFileEdge(key.id, key.project_id, file));
        }
        [stage, subAt, subSeq] = [KNOWLEDGE, NEWEST, LAST];
      }
      if (stage === KNOWLEDGE) {
        for (let row = batch.knowledge.peek(ordinal); row; row = batch.knowledge.peek(ordinal)) {
          if (!addKnowledge(row, sessionNodeId)) return stopInside(KNOWLEDGE, subAt, subSeq, "page_limit");
          touched = true;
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

    /**
     * The reads of a batch over its anchor list. `start` resumes inside the list's one Session: the links after the
     * list's own `after`, Knowledge or Evidence after the parameters here.
     */
    const openBatch = (anchors: PageAnchors, start?: GraphPosition): SessionBatch => {
      const knowledgeAfter: SQLInputValue[] = start?.stage === KNOWLEDGE ? [start.subAt, start.subSeq] : [NEWEST, LAST];
      const evidenceAfter: SQLInputValue[] = start?.stage === EVIDENCE ? [start.subAt, start.subSeq] : [OLDEST, 0];
      return {
        bodies: new AnchoredRows(anchors.iterate<SessionBody>(SESSION_BODIES_SQL)),
        knowledge: new AnchoredRows(anchors.iterate<KnowledgeRow>(SESSION_KNOWLEDGE_SQL, ...knowledgeAfter)),
        evidence: new AnchoredRows(anchors.iterate<EvidenceRow>(SESSION_EVIDENCE_SQL, ...evidenceAfter)),
        links: anchoredLinkCandidates(anchors, meter.remaining + 1),
      };
    };

    if (phase === SESSIONS && !cut) {
      let count = 0;
      let open = true;
      // A cursor inside a Session first finishes it, when it is still a live Session of the scope at the same place.
      if (position.stage < DONE) {
        const anchor = this.db.prepare(SESSION_AT_SQL).get(position.seq, position.at) as SessionKey | undefined;
        if (anchor && projectIds.has(anchor.project_id)) {
          const start = position;
          const linksAfter = start.stage === LINKS ? start.subSeq : 0;
          open = withPageAnchors(this.db, [[anchor.id, linksAfter]], (anchors) =>
            walkSession(anchor, openBatch(anchors, start), 0, start),
          );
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
        const full = () => count >= sessionLimit || nodes.length >= nodeLimit;
        /** Ends the page on a full page with a Session left (the look-ahead key, or a key of the batch). */
        const pageLimit = () => {
          if (nodes.length >= nodeLimit) nodesCut = true;
          cut = "page_limit";
          return false;
        };
        /** Walks one batch over its anchor list; false when the page ended inside it. */
        const walkBatch = (batchKeys: readonly SessionKey[]): boolean =>
          withPageAnchors(
            this.db,
            batchKeys.map((key) => [key.id, 0] as const),
            (anchors) => {
              const batch = openBatch(anchors);
              for (const [ordinal, key] of batchKeys.entries()) {
                if (full()) return pageLimit();
                if (!walkSession(key, batch, ordinal, { stage: DONE, subAt: OLDEST, subSeq: 0 })) return false;
                position = { ...START, phase: SESSIONS, at: key.completed_at, seq: key.walk_seq };
                count += 1;
              }
              return true;
            },
          );
        let batchSize = FIRST_BATCH;
        let ended = true;
        try {
          // Each batch's keys are taken from the merge whole before its anchor list is written, and walked to its end
          // (or the page's) inside that list's scope.
          for (;;) {
            if (full()) {
              if (!keys.next().done) ended = pageLimit();
              break;
            }
            const size = Math.min(batchSize, sessionLimit - count, nodeLimit - nodes.length);
            const batchKeys: SessionKey[] = [];
            while (batchKeys.length < size) {
              const next = keys.next();
              if (next.done) break;
              batchKeys.push(next.value);
            }
            if (batchKeys.length === 0) break;
            batchSize *= 2;
            if (!walkBatch(batchKeys)) {
              ended = false;
              break;
            }
          }
        } finally {
          keys.return();
        }
        if (ended) {
          phase = VOIDED_KNOWLEDGE;
          position = { ...START, phase: VOIDED_KNOWLEDGE };
        }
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
          if (!addUnderProject(row)) return false;
          knowledge.take();
          position = here(key, KNOWLEDGE, row.updated_at, row.walk_seq);
        }
        position = here(key, DONE, OLDEST, 0);
        return true;
      };
      /** The active Knowledge of `keys` after `after`, read over their anchor list, the walk of each in its scope. */
      const walkVoidedBatch = (keys: readonly SessionKey[], after: readonly SQLInputValue[], each: () => void) =>
        withPageAnchors(
          this.db,
          keys.map((key) => [key.id, 0] as const),
          (anchors) => {
            const knowledge = new AnchoredRows(anchors.iterate<KnowledgeRow>(SESSION_KNOWLEDGE_SQL, ...after));
            for (const [ordinal, key] of keys.entries()) {
              each();
              if (!walkVoided(key, knowledge, ordinal)) return false;
            }
            return true;
          },
        );
      let open = true;
      // A cursor inside a voided Session first finishes it, when it is still voided and in the scope.
      if (position.stage === KNOWLEDGE) {
        const anchor = this.db.prepare(VOIDED_SESSION_AT_SQL).get(position.seq) as SessionKey | undefined;
        if (anchor && projectIds.has(anchor.project_id)) {
          meter.remaining -= 1;
          open = walkVoidedBatch([anchor], [position.subAt, position.subSeq], () => undefined);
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
        let batchSize = FIRST_BATCH;
        try {
          for (;;) {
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
            batchSize *= 2;
            // A batch holds no more keys than the meter has left: each key costs one.
            if (!walkVoidedBatch(batchKeys, [NEWEST, LAST], () => (meter.remaining -= 1))) break;
          }
        } finally {
          keys.return();
        }
      }
      if (!cut) {
        phase = PROJECT_KNOWLEDGE;
        position = { ...START, phase: PROJECT_KNOWLEDGE };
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
      try {
        for (let next = stream.next(); !next.done; next = stream.next()) {
          const row = next.value;
          if (!addUnderProject(row)) break;
          position = { ...START, phase: PROJECT_KNOWLEDGE, at: row.updated_at, seq: row.walk_seq };
        }
      } finally {
        stream.return();
      }
    }

    const hasNext = cut !== undefined;
    const nextCursor = hasNext
      ? resumeCursor(GRAPH_WALK, position, from ? toValues(from) : undefined, { filter }, scope)
      : undefined;
    const completeness: Completeness =
      cut !== undefined && nextCursor !== undefined ? { state: "partial", reason: cut, nextCursor } : COMPLETE;
    const totals = from === undefined ? this.totals(projects) : undefined;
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

  /** Counts over the whole scope, each one aggregate row; nothing is counted from listed rows. */
  private totals(
    projects: readonly ProjectRecord[],
  ): Pick<GraphResult, "totalNodes" | "totalEdges" | "totalNodesByKind"> {
    if (projects.length === 0) return { totalNodes: 0, totalEdges: 0, totalNodesByKind: { ...ZERO_TOTALS } };
    // Every count is driven from the scope's projects, read by the caller in this read transaction and bound as one
    // list (alias `ids`), each project's rows through a named index, so no statistics change its walk
    // (docs/architecture.md, "資料庫沒有規劃器統計"). Bound, the list is parsed once per statement; rebuilt from
    // `projects` by each statement it cost a pass over the tracked projects as well. Cost per statement: a seek per
    // project and the rows it counts.
    const list = idListJson(projects.map((project) => project.id));
    const liveSessions = `${byIdList("idx_sessions_project_voided_completed", "s")} ON s.project_id = ids.value`;
    const liveScope = "s.voided_at IS NULL";
    const sessions = this.db
      .prepare(
        `SELECT COUNT(*) AS count, ${CHANGED_FILE_EDGE_COUNT_SQL} AS files
         FROM ${liveSessions} WHERE ${liveScope}`,
      )
      .get(list) as { count: number; files: number };
    const count = (sql: string, lists = 1) =>
      (this.db.prepare(sql).get(...Array.from({ length: lists }, () => list)) as { count: number }).count;
    const files = count(fileNodeCountSql(liveSessions, liveScope));
    const knowledge = count(`SELECT COUNT(*) AS count
      FROM ${byIdList("idx_knowledge_project_status_updated_walk", "k")} ON k.project_id = ids.value
      WHERE k.status = 'active'`);
    const evidence = count(`SELECT COUNT(*) AS count
      FROM ${liveSessions} CROSS JOIN ${throughIndex("idx_evidence_session_live", "e")} ON e.session_id = s.id
      WHERE ${liveScope} AND e.voided_at IS NULL`);
    // Each live link of the scope's live Sessions, then its other Session by its key, in the scope too.
    const links = count(liveLinkCountSql(liveSessions, liveScope), 2);
    return {
      totalNodes: projects.length + sessions.count + files + knowledge + evidence,
      totalEdges: links + sessions.count + sessions.files + knowledge + evidence,
      totalNodesByKind: { project: projects.length, session: sessions.count, knowledge, evidence, file: files },
    };
  }
}
