import type { DatabaseSync } from "node:sqlite";
import type {
  Completeness,
  GraphEdge,
  GraphNode,
  GraphPathQuery,
  GraphPathResult,
  GraphPathStep,
  GraphSkippedResult,
  PolicyDecision,
  ProjectRecord,
  VerificationSummary,
} from "@work-intelligence/core";
import { COMPLETE, combineCompleteness } from "@work-intelligence/core";
import { truncateText } from "@work-intelligence/shared";
import { coChangedEdge, DEFAULT_CO_CHANGE_SESSIONS, stepReason } from "./graph-derivation.js";
import { projectionReadState, type ProjectionReadState } from "./projector/read-gate.js";
import { isKeyName } from "./projector/graph-file-counts.js";
import { CHANGED_PATHS } from "./projector/session-paths.js";
import { parseJson } from "./session-record-codecs.js";
import {
  changedFileEdge,
  FileEntries,
  fileNode,
  sessionFiles,
  sessionsOfBoth,
  sessionsOfFile,
} from "./query/graph-files.js";
import { linkCandidates, readBounded, METER_ONLY, type ReadMeter } from "./query/link-candidates.js";
import { throughIndex } from "./database-schema.js";
import { PROJECT_COLUMN_SQL } from "./query/single-candidate.js";
import { refusal } from "./policy-helper.js";

/**
 * Work a path search may do: candidate relations it reads (valid or not, from every node it expands; every node after
 * the two ends is found by one, so nodes are at most maxEdges + 2).
 */
const PATH_SEARCH_BUDGET: PathSearchBudget = { maxEdges: 1_000 };
/**
 * How far two ends whose sizes are not kept are first counted: more than nearly every file has Sessions. A size is kept
 * when fewer rows than that tell it.
 */
const FIRST_CAP = 16;

type PathAnswer = Extract<GraphPathResult, { outcome: "graph_path" }>;

export interface PathSearchBudget {
  readonly maxEdges: number;
}

export interface PathSearchScope {
  checkProjectRoot(projectRoot: string): PolicyDecision;
  checkProject(project: ProjectRecord): PolicyDecision;
  getProjectById(projectId: string): ProjectRecord | undefined;
}

interface Neighbour {
  edge: GraphEdge;
  next: string;
}

/** One candidate relation of a node as read: a neighbour, or null for a row read and found not to be one. */
type Candidate = Neighbour | null;

interface SessionNode {
  id: string;
  projectId: string;
  title: string;
  completedAt: string;
  changedFiles: string[];
  verificationStatus: string;
}

type TrackedProjectRow = { id: string; name: string; root_path: string; status: string };

interface SearchSide {
  /** Every node this side reached, with the node it came from and its distance from this side's start. */
  reached: Map<string, { previous: string; edge: GraphEdge; depth: number }>;
  /** The nodes at depth `closed`, whose relations are read next. */
  frontier: string[];
  /**
   * Levels fully expanded: every node of depth below `closed` had every candidate relation read. So every node within
   * distance `closed` of this side's start is in `reached` with its exact distance.
   */
  closed: number;
}

function newSide(start: string): SearchSide {
  return {
    reached: new Map([[start, { previous: start, edge: undefined as unknown as GraphEdge, depth: 0 }]]),
    frontier: [start],
    closed: 0,
  };
}

/** A project's live Sessions, newest first: `s.project_id = ? AND s.voided_at IS NULL` is the index's key. */
const LIVE_SESSIONS_OF_PROJECT = throughIndex("idx_sessions_project_voided_completed", "s");

function recorded(edge: Omit<GraphEdge, "provenance">): GraphEdge {
  return { ...edge, provenance: "recorded" };
}

/** The graph's own node ids split into a kind and the parts they were made of; file paths may contain colons. */
function parseNodeId(id: string): { kind: string; parts: string[] } | undefined {
  const kind = id.slice(0, id.indexOf(":"));
  const rest = id.slice(kind.length + 1);
  if (kind === "file") {
    const separator = rest.indexOf(":");
    return separator <= 0 ? undefined : { kind, parts: [rest.slice(0, separator), rest.slice(separator + 1)] };
  }
  return ["project", "session", "knowledge", "evidence"].includes(kind) && rest ? { kind, parts: [rest] } : undefined;
}

/**
 * Breadth-first search from both ends over the recorded relations, reading each node's relations from SQL when it is
 * expanded instead of building the page-shaped graph first, so a relay Session is found wherever it sits in the
 * project's history. Each node's relations are one lazy stream of candidates; a statement's WHERE holds only what its
 * index serves, and everything else that decides whether a row is a relation (a voided Session, a project that is not
 * tracked or out of scope, a removed Knowledge) is returned as a column and decided here, so every row SQLite reads is
 * a candidate this search pays for, but for the rows of a file's other spellings (case, Unicode form), which stand in
 * the same index range. One meter of `maxEdges` candidates serves the whole search.
 *
 * Shortest-path proof: `closed` counts a side's fully expanded levels, so between two levels each side holds exactly the
 * nodes within `closed` of its start. While no node is held by both, the distance is above closed_from + closed_to: a
 * shorter path would have a node within both radii. The next level adds nodes at closed + 1, so the first node it shares
 * with the other side closes a path of closed_from + closed_to + 1 steps at most, which is therefore shortest. A side
 * with nothing left to expand holds its whole component, so no shared node then means no path. Only when the meter ends
 * before either is the answer partial: no path found yet.
 *
 * A file's Sessions come from the path projection's index, each checked against its own row, so a relation shown is
 * always real; one the index does not hold yet can be missing. So "shortest" and "no path" also need the index to be
 * complete for the projects whose files were asked for; one recorded relation needs nothing.
 *
 * With `includeDerived` two files are neighbours too when enough Sessions of few files changed both, counted while the
 * file's Sessions are read and related at the Session that makes them enough. Such files already share those Sessions,
 * so the relation shortens paths and connects nothing new.
 */
export class GraphPathSearch {
  private readonly nodes = new Map<string, GraphNode | null>();
  private readonly sessions = new Map<string, SessionNode | null>();
  /** What each node a side waited to expand will add, as far as it was counted (`expansionSize`). */
  private readonly sizes = new Map<string, { size: number; exact: boolean }>();
  /** Whether a few seeks told the size of a file; the size is in `sizes` then. */
  private readonly keptSizes = new Map<string, boolean>();
  /** What the path index can say of each project whose files were asked for. */
  private readonly fileIndexes = new Map<string, ProjectionReadState>();
  private readonly projectsInScope = new Map<string, TrackedProjectRow | null>();
  private scopeProjectId: string | undefined;
  /** The folder a request by `projectRoot` named; the project node shows it as `projectAsAsked` does. */
  private askedRoot: string | undefined;
  private includeDerived = false;
  private readonly fileEntries: FileEntries;
  /** The least number of candidates the budget does not cover. */
  private readonly uncovered: number;

  public constructor(
    private readonly db: DatabaseSync,
    private readonly scope: PathSearchScope,
    private readonly budget: PathSearchBudget = PATH_SEARCH_BUDGET,
  ) {
    this.fileEntries = new FileEntries(db);
    this.uncovered = budget.maxEdges + 1;
  }

  /** In the caller's read transaction, after its try to bring the path index up to date. */
  public run(query: GraphPathQuery): GraphPathResult {
    this.includeDerived = query.includeDerived ?? false;
    const resolved = this.resolveScope(query);
    if ("outcome" in resolved) return resolved;
    this.scopeProjectId = resolved.projectId;
    const missing = [query.from, query.to].filter((id) => this.node(id) === undefined);
    if (missing.length > 0) {
      return this.asIndexed({
        outcome: "graph_path",
        found: false,
        steps: [],
        searchedNodes: 0,
        reason: `這個範圍內找不到節點（可能不存在、已作廢，或不屬於記錄中的專案）：${missing.join("、")}。`,
        completeness: COMPLETE,
      });
    }
    return this.asIndexed(this.search(query.from, query.to));
  }

  /** The answer with what the path index left out of it. */
  private asIndexed(result: PathAnswer): PathAnswer {
    const gaps = [...this.fileIndexes.values()].flatMap(({ completeness }) =>
      completeness.state === "pending" ? [completeness] : [],
    );
    // Nothing is shorter than one recorded relation; a derived one still states a count the index may not have all of.
    const settled = result.steps.length === 1 && result.steps[0]!.edge.provenance === "recorded";
    if (gaps.length === 0 || settled) return result;
    return {
      ...result,
      reason: result.found
        ? "這條路徑存在，但檔案索引沒有涵蓋所有紀錄；可能有更短的路徑，共同修改的次數也可能更多。"
        : `${result.reason ?? ""}檔案索引沒有涵蓋所有紀錄，沒有看到的檔案或關係可能連結這兩個節點，不能當成兩者沒有關係。`,
      completeness: combineCompleteness(result.completeness, gaps),
    };
  }

  /** One state per project for the whole search, which runs in one snapshot. */
  private fileIndexReadable(projectId: string): boolean {
    let state = this.fileIndexes.get(projectId);
    if (!state) {
      state = projectionReadState(this.db, [CHANGED_PATHS], [projectId]);
      this.fileIndexes.set(projectId, state);
    }
    return state.readable;
  }

  private resolveScope(query: GraphPathQuery): { projectId?: string } | GraphSkippedResult {
    let projectId = query.projectId;
    if (query.projectRoot) {
      const decision = this.scope.checkProjectRoot(query.projectRoot);
      if (!decision.allowed || !decision.project) {
        return refusal(decision, { projectRoot: decision.canonicalRoot });
      }
      if (projectId && projectId !== decision.project.id) {
        return refusal(
          { projectStatus: decision.projectStatus, reason: "Project scope does not match projectRoot." },
          { projectRoot: decision.canonicalRoot },
        );
      }
      projectId = decision.project.id;
      this.askedRoot = decision.canonicalRoot;
    }
    if (projectId) {
      const project = this.scope.getProjectById(projectId);
      if (!project) return { projectId };
      const decision = this.scope.checkProject(project);
      if (!decision.allowed || !decision.project) {
        return refusal(decision, { projectRoot: decision.canonicalRoot });
      }
    }
    return { projectId };
  }

  private search(fromId: string, toId: string): PathAnswer {
    const forward = newSide(fromId);
    const backward = newSide(toId);
    if (fromId === toId) return this.path(forward, backward, fromId, 1);
    const meter: ReadMeter = { remaining: this.budget.maxEdges };
    const none = (reason: string, completeness: Completeness) => ({
      outcome: "graph_path" as const,
      found: false,
      steps: [],
      searchedNodes: forward.reached.size + backward.reached.size,
      reason,
      completeness,
    });
    while (forward.frontier.length > 0 && backward.frontier.length > 0) {
      const side = this.costsLess(backward.frontier, forward.frontier) ? backward : forward;
      const other = side === forward ? backward : forward;
      const next: string[] = [];
      for (const current of side.frontier) {
        // Breadth-first search needs every neighbour of a node, so only the meter bounds the read.
        const read = readBounded(this.candidates(current), {
          accept: (candidate: Candidate) => candidate ?? undefined,
          limit: METER_ONLY,
          meter,
        });
        for (const { next: node, edge } of read.items) {
          if (side.reached.has(node)) continue;
          side.reached.set(node, { previous: current, edge, depth: side.closed + 1 });
          // The shared node is held by both sides and counted once.
          if (other.reached.has(node))
            return this.path(forward, backward, node, forward.reached.size + backward.reached.size - 1);
          next.push(node);
        }
        if (read.state !== "ended") {
          return none(
            "搜尋在讀完所有關係前就達到工作上限；沒有看到的關係可能連結這兩個節點，不能當成兩者沒有關係，請縮小專案範圍再查。",
            {
              state: "partial",
              reason: "work_budget",
              unresumable: {
                window: "graph.pathSearch",
                examined: this.budget.maxEdges - meter.remaining,
                limit: this.budget.maxEdges,
              },
            },
          );
        }
      }
      side.closed += 1;
      side.frontier = next;
    }
    return none("在已記錄的關係中找不到連結這兩個節點的路徑。", COMPLETE);
  }

  /** The path through `meeting`, which both sides reached: forward from `from`, then backward to `to`. */
  private path(forward: SearchSide, backward: SearchSide, meeting: string, searchedNodes: number): PathAnswer {
    const steps: GraphPathStep[] = [];
    for (let current = meeting; forward.reached.get(current)!.depth > 0;) {
      const { previous, edge } = forward.reached.get(current)!;
      steps.unshift(this.step(previous, current, edge));
      current = previous;
    }
    for (let current = meeting; backward.reached.get(current)!.depth > 0;) {
      const { previous, edge } = backward.reached.get(current)!;
      steps.push(this.step(current, previous, edge));
      current = previous;
    }
    return { outcome: "graph_path", found: true, steps, searchedNodes, completeness: COMPLETE };
  }

  private step(fromId: string, toId: string, met: GraphEdge): GraphPathStep {
    const from = this.node(fromId)!;
    const to = this.node(toId)!;
    const edge = met.provenance === "derived" ? this.coChanged(from, to) : met;
    return { from, to, edge, reason: stepReason(edge, from, to) };
  }

  /**
   * A co-change of the path with its count, which the search left at the threshold: |{ s : s lists both files }|. The
   * threshold was seen, so it stays the least while the index is behind. Only the file the search ended in can have
   * more Sessions than the meter, so a path costs at most the meter and the smaller file of that one edge.
   */
  private coChanged(a: GraphNode, b: GraphNode): GraphEdge {
    const [few, many] = this.costsLess([b.id], [a.id]) ? [b, a] : [a, b];
    const count = sessionsOfBoth(this.db, a.projectId!, [few.label, many.label]);
    return coChangedEdge(a.id, b.id, Math.max(DEFAULT_CO_CHANGE_SESSIONS, count));
  }

  /**
   * Whether reading the nodes `a` costs fewer candidates than reading `b`. The lighter side is expanded next, which the
   * proof does not depend on: so an end that a few candidates read whole is not kept waiting by a file every Session
   * changed. With W the full size, W(a) < W(b) is W(a) < min(W(b), W(a) + 1): once one side is counted, the other needs no
   * more than one entry past it. So the side cheaper to count goes first, and where a few seeks tell its size the other
   * counts at most W + 1 entries. Otherwise both are counted up to `cap`, which grows until one is below it: with F =
   * FIRST_CAP, U = `uncovered` and w the lighter side's size, each counts at most
   *   F             entries where w < F, whatever the heavier one's size
   *   F + U         where w < U: a step in between would cost two large files a further count
   *   F + 16/3 · w  past that, `cap` growing by 4
   */
  private costsLess(a: readonly string[], b: readonly string[]): boolean {
    const [costOfA, costOfB] = [this.costOfWeighing(a), this.costOfWeighing(b)];
    const [first, other] = costOfB < costOfA ? [b, a] : [a, b];
    const firstCap = Math.min(costOfA, costOfB) === 0 ? this.uncovered : FIRST_CAP;
    for (let cap = firstCap; ; cap = Math.max(this.uncovered, cap * 4)) {
      const size = this.weight(first, cap);
      const sizeOfOther = this.weight(other, Math.min(cap, size + 1));
      if (Math.min(size, sizeOfOther) < cap) return first === a ? size < sizeOfOther : sizeOfOther < size;
    }
  }

  /**
   * What telling the size of a side takes, the least first:
   *   0  a few seeks: nodes of few relations, and at most one file, whose count is kept
   *   1  a few seeks per file
   *   2  a row read per Session: a project's, or those of a file whose count is not kept
   */
  private costOfWeighing(nodeIds: readonly string[]): 0 | 1 | 2 {
    const files: string[] = [];
    for (const id of nodeIds) {
      const node = parseNodeId(id);
      if (node?.kind === "project" || (node?.kind === "file" && !isKeyName(node.parts[1]!))) return 2;
      if (node?.kind === "file") files.push(id);
    }
    if (files.length > 1) return 1;
    return files.every((id) => this.hasKeptSize(id)) ? 0 : 2;
  }

  private hasKeptSize(fileId: string): boolean {
    let kept = this.keptSizes.get(fileId);
    if (kept === undefined) {
      const [projectId, path] = parseNodeId(fileId)!.parts;
      const size = this.fileEntries.kept(projectId!, path!, FIRST_CAP, this.uncovered);
      kept = size !== undefined;
      this.keptSizes.set(fileId, kept);
      if (size !== undefined) this.sizes.set(fileId, { size, exact: true });
    }
    return kept;
  }

  /** What reading the nodes will cost, in candidates: exact below `cap`, where the count stops. */
  private weight(nodeIds: readonly string[], cap: number): number {
    let sum = 0;
    for (const id of nodeIds) {
      sum += this.expansionSize(id, cap - sum);
      if (sum >= cap) return cap;
    }
    return sum;
  }

  /** `readSize`, remembered: exact below `enough`. */
  private expansionSize(nodeId: string, enough: number): number {
    const known = this.sizes.get(nodeId);
    if (known && (known.exact || known.size >= enough)) return known.size;
    const size = this.readSize(nodeId, enough);
    this.sizes.set(nodeId, { size, exact: size < enough });
    return size;
  }

  /**
   * A project's Sessions, a file's entries in their lists, and 1 for a node of another kind, whose relations are few.
   * Both are counted up to `enough`, a project's no further than the budget.
   */
  private readSize(nodeId: string, enough: number): number {
    const parsed = parseNodeId(nodeId);
    if (parsed?.kind === "project") return this.projectWeight(parsed.parts[0]!, enough);
    return parsed?.kind === "file" ? this.fileEntries.count(parsed.parts[0]!, parsed.parts[1]!, enough) : 1;
  }

  /**
   * The project's row when it is tracked and in this search's scope: one primary-key read per project, remembered, which
   * both the project's node and the scope check of every other node use. Each statement below reads its own table by a
   * named index and leaves the project to this check; a joined `projects` was read first or scanned per row as the
   * planner statistics decided.
   */
  private trackedProject(projectId: string): TrackedProjectRow | undefined {
    if (this.scopeProjectId !== undefined && projectId !== this.scopeProjectId) return undefined;
    let row = this.projectsInScope.get(projectId);
    if (row === undefined) {
      row =
        (this.db
          .prepare(
            `SELECT p.id, p.name, p.root_path, p.status FROM ${throughIndex("sqlite_autoindex_projects_1", "p")}
             WHERE p.id = ? AND p.status = 'tracked'`,
          )
          .get(projectId) as TrackedProjectRow | undefined) ?? null;
      this.projectsInScope.set(projectId, row);
    }
    return row ?? undefined;
  }

  private inScope(projectId: string): boolean {
    return this.trackedProject(projectId) !== undefined;
  }

  /** Node as the graph read shapes it, or undefined when it does not exist in this scope. */
  private node(id: string): GraphNode | undefined {
    const cached = this.nodes.get(id);
    if (cached !== undefined) return cached ?? undefined;
    const node = this.loadNode(id);
    this.nodes.set(id, node ?? null);
    return node;
  }

  private loadNode(id: string): GraphNode | undefined {
    const parsed = parseNodeId(id);
    if (!parsed) return undefined;
    switch (parsed.kind) {
      case "project": {
        const row = this.trackedProject(parsed.parts[0]!);
        return row
          ? {
              id,
              kind: "project",
              label: row.name,
              projectId: row.id,
              metadata: { rootPath: this.askedRoot ?? row.root_path, status: row.status },
            }
          : undefined;
      }
      case "session": {
        const session = this.session(parsed.parts[0]!);
        if (!session) return undefined;
        return {
          id,
          kind: "session",
          label: session.title,
          projectId: session.projectId,
          sessionId: session.id,
          metadata: {
            completedAt: session.completedAt,
            changedFilesCount: session.changedFiles.length,
            verification: session.verificationStatus,
          },
        };
      }
      case "file": {
        const [projectId, path] = parsed.parts as [string, string];
        return this.fileInScope(projectId, path) ? fileNode(projectId, path) : undefined;
      }
      case "knowledge": {
        const row = this.db
          .prepare(
            `SELECT k.id, k.project_id, k.session_id, k.kind, k.title, k.status, k.tags_json
             FROM ${throughIndex("sqlite_autoindex_knowledge_1", "k")} WHERE k.id = ? AND k.status = 'active'`,
          )
          .get(parsed.parts[0]!) as KnowledgeNodeRow | undefined;
        return row && this.inScope(row.project_id) ? this.knowledgeNode(row) : undefined;
      }
      default: {
        const row = this.db
          .prepare(
            `SELECT e.id, e.session_id, e.project_id, e.kind, e.reference, e.summary, e.captured_at,
                    s.project_id AS session_project_id
             FROM ${throughIndex("sqlite_autoindex_evidence_1", "e")}
             CROSS JOIN ${throughIndex("sqlite_autoindex_sessions_1", "s")} ON s.id = e.session_id
             WHERE e.id = ? AND s.voided_at IS NULL AND e.voided_at IS NULL`,
          )
          .get(parsed.parts[0]!) as (EvidenceNodeRow & { session_project_id: string }) | undefined;
        return row && this.inScope(row.session_project_id) ? this.evidenceNode(row) : undefined;
      }
    }
  }

  private fileInScope(projectId: string, path: string): boolean {
    return (
      this.inScope(projectId) && this.fileIndexReadable(projectId) && this.fileEntries.count(projectId, path, 1) > 0
    );
  }

  private knowledgeNode(row: KnowledgeNodeRow): GraphNode {
    return {
      id: `knowledge:${row.id}`,
      kind: "knowledge",
      label: row.title,
      projectId: row.project_id,
      sessionId: row.session_id ?? undefined,
      metadata: { kind: row.kind, status: row.status, tagsCount: parseJson<string[]>(row.tags_json, []).length },
    };
  }

  private evidenceNode(row: EvidenceNodeRow): GraphNode {
    return {
      id: `evidence:${row.id}`,
      kind: "evidence",
      label: `${row.kind}: ${truncateText(row.summary ?? row.reference, 120)}`,
      projectId: row.project_id,
      sessionId: row.session_id,
      metadata: { kind: row.kind, reference: row.reference, capturedAt: row.captured_at },
    };
  }

  private session(id: string): SessionNode | undefined {
    let session = this.sessions.get(id);
    if (session === undefined) {
      session = this.readSession(id) ?? null;
      this.sessions.set(id, session);
    }
    return session ?? undefined;
  }

  private readSession(id: string): SessionNode | undefined {
    const row = this.db
      .prepare(
        `SELECT s.id, s.project_id, s.title, s.completed_at, s.changed_files_json, s.verification_json
         FROM ${throughIndex("sqlite_autoindex_sessions_1", "s")} WHERE s.id = ? AND s.voided_at IS NULL`,
      )
      .get(id) as SessionNodeRow | undefined;
    return row && this.inScope(row.project_id)
      ? {
          id: row.id,
          projectId: row.project_id,
          title: row.title,
          completedAt: row.completed_at,
          changedFiles: sessionFiles(row),
          verificationStatus:
            parseJson<VerificationSummary | undefined>(row.verification_json, undefined)?.status ?? "not_supplied",
        }
      : undefined;
  }

  /** A project's live Sessions, counted no further than `enough` or the budget. */
  private projectWeight(projectId: string, enough: number): number {
    return (
      this.db
        .prepare(
          `SELECT COUNT(*) AS n FROM (SELECT 1 FROM ${LIVE_SESSIONS_OF_PROJECT}
            WHERE s.project_id = ? AND s.voided_at IS NULL LIMIT ?)`,
        )
        .get(projectId, Math.min(enough, this.uncovered)) as { n: number }
    ).n;
  }

  /** A Session reached by a relation is a node when it is live and its project is tracked and in scope. */
  private sessionNodeAllowed(row: {
    voided_at: string | null;
    project_id: string | null;
    project_status: string | null;
  }) {
    return (
      row.voided_at === null &&
      row.project_status === "tracked" &&
      (this.scopeProjectId === undefined || row.project_id === this.scopeProjectId)
    );
  }

  /**
   * The candidate relations of a node, read lazily, concrete relations first and "project contains Session" last: a
   * project touches every Session, so walking through it explains little. Every row read is one candidate, a relation
   * or null. Each statement reads its index range in index order with no LIMIT and no sort, so the rows the search
   * pulls are the rows SQLite reads.
   */
  private candidates(id: string): IterableIterator<Candidate> {
    const parsed = parseNodeId(id);
    if (!parsed) return [].values();
    const [first, path] = parsed.parts as [string, string];
    switch (parsed.kind) {
      case "project":
        return this.projectCandidates(id, first);
      case "session":
        return this.sessionCandidates(id, first);
      case "file":
        return this.fileCandidates(id, first, path);
      case "knowledge":
        return this.knowledgeCandidates(id, first);
      default:
        return this.evidenceCandidates(id, first);
    }
  }

  private *projectCandidates(id: string, projectId: string): Generator<Candidate> {
    // Knowledge of the project that no live Session holds (a live Session's Knowledge is reached through it).
    for (const row of this.db
      .prepare(
        `SELECT k.id,
                (SELECT s.voided_at IS NULL FROM ${throughIndex("sqlite_autoindex_sessions_1", "s")}
                 WHERE s.id = k.session_id) AS session_live
           FROM ${throughIndex("idx_knowledge_project_status_updated_walk", "k")}
          WHERE k.project_id = ? AND k.status = 'active'
          ORDER BY k.updated_at DESC, k.walk_seq DESC`,
      )
      .iterate(projectId) as Iterable<{ id: string; session_live: number | null }>) {
      yield row.session_live !== 1 ? this.knowledgeEdge(row.id, id) : null;
    }
    for (const row of this.db
      .prepare(
        `SELECT s.id FROM ${LIVE_SESSIONS_OF_PROJECT} WHERE s.project_id = ? AND s.voided_at IS NULL
          ORDER BY s.completed_at DESC, s.walk_seq DESC`,
      )
      .iterate(projectId) as Iterable<{ id: string }>) {
      yield {
        next: `session:${row.id}`,
        edge: recorded({
          id: `contains:${projectId}:${row.id}`,
          from: id,
          to: `session:${row.id}`,
          kind: "contains",
        }),
      };
    }
  }

  private *sessionCandidates(id: string, sessionId: string): Generator<Candidate> {
    const session = this.session(sessionId);
    if (!session) return;
    for (const file of session.changedFiles) {
      yield {
        next: this.knownFile(session.projectId, file),
        edge: recorded(changedFileEdge(session.id, session.projectId, file)),
      };
    }
    for (const row of this.db
      .prepare(
        `SELECT k.id, k.status FROM ${throughIndex("idx_knowledge_session_updated", "k")}
         WHERE k.session_id = ? ORDER BY k.updated_at DESC`,
      )
      .iterate(session.id) as Iterable<{ id: string; status: string }>) {
      yield row.status === "active" ? this.knowledgeEdge(row.id, id) : null;
    }
    for (const row of this.db
      .prepare(
        `SELECT e.id, e.voided_at FROM ${throughIndex("idx_evidence_session_captured", "e")}
         WHERE e.session_id = ? ORDER BY e.captured_at ASC`,
      )
      .iterate(session.id) as Iterable<{ id: string; voided_at: string | null }>) {
      yield row.voided_at === null
        ? {
            next: `evidence:${row.id}`,
            edge: recorded({
              id: `has-evidence:${session.id}:${row.id}`,
              from: id,
              to: `evidence:${row.id}`,
              kind: "has_evidence",
            }),
          }
        : null;
    }
    const links = linkCandidates(this.db, "all", session.id, 0);
    try {
      for (let row = links.next(); !row.done; row = links.next()) {
        const link = row.value;
        if (link.other_id === null || !this.sessionNodeAllowed(link)) {
          yield null;
          continue;
        }
        const [made, to] = link.direction === 0 ? [session.id, link.other_id] : [link.other_id, session.id];
        yield {
          next: `session:${link.other_id}`,
          edge: recorded({
            id: `session_link:${made}:${to}`,
            from: `session:${to}`,
            to: `session:${made}`,
            kind: "session_link",
          }),
        };
      }
    } finally {
      links.return?.();
    }
    yield {
      next: `project:${session.projectId}`,
      edge: recorded({
        id: `contains:${session.projectId}:${session.id}`,
        from: `project:${session.projectId}`,
        to: id,
        kind: "contains",
      }),
    };
  }

  private *fileCandidates(id: string, projectId: string, path: string): Generator<Candidate> {
    if (!this.fileIndexReadable(projectId)) return;
    const together = new Map<string, number>();
    for (const row of sessionsOfFile(this.db, projectId, path, this.includeDerived)) {
      if (!row.listed) {
        yield null;
        continue;
      }
      yield { next: `session:${row.id}`, edge: recorded(changedFileEdge(row.id, projectId, path)) };
      for (const file of new Set(row.narrowFiles)) {
        if (file === path) continue;
        const count = (together.get(file) ?? 0) + 1;
        together.set(file, count);
        // A count only grows, so the relation holds from here on, however much of the file is read. `coChanged` counts on.
        if (count !== DEFAULT_CO_CHANGE_SESSIONS) continue;
        const next = this.knownFile(projectId, file);
        yield { next, edge: coChangedEdge(id, next, count) };
      }
    }
  }

  private *knowledgeCandidates(id: string, knowledgeId: string): Generator<Candidate> {
    const node = this.node(id);
    if (!node) return;
    const parentId = this.parentOfKnowledge(knowledgeId, node);
    yield {
      next: parentId,
      edge: recorded({
        id: `has-knowledge:${parentId}:${knowledgeId}`,
        from: parentId,
        to: id,
        kind: "has_knowledge",
      }),
    };
  }

  private *evidenceCandidates(id: string, evidenceId: string): Generator<Candidate> {
    const node = this.node(id);
    if (node?.sessionId) {
      yield {
        next: `session:${node.sessionId}`,
        edge: recorded({
          id: `has-evidence:${node.sessionId}:${evidenceId}`,
          from: `session:${node.sessionId}`,
          to: id,
          kind: "has_evidence",
        }),
      };
    }
  }

  /** A Knowledge item's parent: its Session when that Session is a live node here, its project otherwise. */
  private parentOfKnowledge(knowledgeId: string, node: GraphNode): string {
    const row = this.db
      .prepare(
        `SELECT s.voided_at, s.project_id, ${PROJECT_COLUMN_SQL("s", "status")} AS project_status
         FROM ${throughIndex("sqlite_autoindex_knowledge_1", "k")}
         CROSS JOIN ${throughIndex("sqlite_autoindex_sessions_1", "s")} ON s.id = k.session_id WHERE k.id = ?`,
      )
      .get(knowledgeId) as { voided_at: string | null; project_id: string; project_status: string } | undefined;
    return node.sessionId && row && this.sessionNodeAllowed(row)
      ? `session:${node.sessionId}`
      : `project:${node.projectId}`;
  }

  /** The id of a file a Session's own row lists, which is a node whether or not the index holds it yet. */
  private knownFile(projectId: string, path: string): string {
    const node = fileNode(projectId, path);
    this.nodes.set(node.id, node);
    return node.id;
  }

  private knowledgeEdge(knowledgeId: string, parentId: string): Neighbour {
    return {
      next: `knowledge:${knowledgeId}`,
      edge: recorded({
        id: `has-knowledge:${parentId}:${knowledgeId}`,
        from: parentId,
        to: `knowledge:${knowledgeId}`,
        kind: "has_knowledge",
      }),
    };
  }
}

interface KnowledgeNodeRow {
  id: string;
  project_id: string;
  session_id: string | null;
  kind: string;
  title: string;
  status: string;
  tags_json: string;
}

interface EvidenceNodeRow {
  id: string;
  session_id: string;
  project_id: string;
  kind: string;
  reference: string;
  summary: string | null;
  captured_at: string;
}

interface SessionNodeRow {
  id: string;
  project_id: string;
  title: string;
  completed_at: string;
  changed_files_json: string;
  verification_json: string | null;
}
