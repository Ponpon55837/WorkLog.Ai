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
  UnresumableWindow,
  VerificationSummary,
} from "@work-intelligence/core";
import { COMPLETE } from "@work-intelligence/core";
import { truncateText } from "@work-intelligence/shared";
import { stepReason } from "./graph-derivation.js";
import { parseChangedFiles, parseJson } from "./session-record-codecs.js";
import { linkCandidates, readBounded, METER_ONLY, type ReadMeter } from "./query/link-candidates.js";
import { throughIndex } from "./database-schema.js";
import { PROJECT_COLUMN_SQL } from "./query/single-candidate.js";

/**
 * Work a recorded-relation path search may do: candidate relations it reads (valid or not, from every node it expands;
 * every node after the two ends is found by one, so nodes are at most maxEdges + 2), and Session rows it scans for a
 * file (a project scan until a file's Sessions are an index range, Phase 2 P2-6e).
 */
const PATH_SEARCH_BUDGET: PathSearchBudget = { maxEdges: 1_000, maxScannedSessions: 20_000 };

export interface PathSearchBudget {
  readonly maxEdges: number;
  readonly maxScannedSessions: number;
}

export interface PathSearchScope {
  checkProjectRoot(projectRoot: string): PolicyDecision;
  checkProjectById(projectId: string): PolicyDecision;
  getProjectById(projectId: string): ProjectRecord | undefined;
}

interface Neighbour {
  edge: GraphEdge;
  next: string;
}

/** One candidate relation of a node as read: a neighbour, or null for a row read and found not to be one. */
type Candidate = Neighbour | null;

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
  /** The budget that ended this side inside its level `closed`; it expands no further, and its `closed` stays exact. */
  cut: "meter" | "scan" | undefined;
}

function newSide(start: string): SearchSide {
  return {
    reached: new Map([[start, { previous: start, edge: undefined as unknown as GraphEdge, depth: 0 }]]),
    frontier: [start],
    closed: 0,
    cut: undefined,
  };
}

/** A project's live Sessions, newest first: `s.project_id = ? AND s.voided_at IS NULL` is the index's key. */
const LIVE_SESSIONS_OF_PROJECT = throughIndex("idx_sessions_project_voided_completed", "s");

const CHANGED_FILES_ARRAY_SQL = `CASE WHEN json_valid(s.changed_files_json)
    THEN CASE WHEN json_type(s.changed_files_json) = 'array' THEN s.changed_files_json ELSE '[]' END
    ELSE '[]' END`;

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
 * a candidate this search pays for. One meter of `maxEdges` candidates serves the whole search.
 *
 * Shortest-path proof: `closed` counts a side's fully expanded levels, so every node within that distance of its start
 * is in its map with the exact distance; μ is the least depth sum of a node both sides hold. A path of length μ is
 * shortest once μ ≤ closed_from + closed_to + 1: a shorter path would have a node within both closed radii, held by
 * both with exact depths, so μ would be at most its length. A side the budget cuts stops with its `closed` unchanged
 * and the other side goes on, so the proof still holds. A side with every level expanded and nothing left to expand
 * holds its whole component exactly: μ is then the distance, or there is no path. When the budget stops both sides
 * first, the answer is partial: the path of length μ (real, not proven shortest) or none.
 */
export class GraphPathSearch {
  private readonly nodes = new Map<string, GraphNode | null>();
  private readonly sessionCounts = new Map<string, number>();
  private readonly projectsInScope = new Map<string, TrackedProjectRow | null>();
  private scopeProjectId: string | undefined;

  public constructor(
    private readonly db: DatabaseSync,
    private readonly scope: PathSearchScope,
    private readonly budget: PathSearchBudget = PATH_SEARCH_BUDGET,
  ) {}

  public run(query: GraphPathQuery): GraphPathResult {
    const resolved = this.resolveScope(query);
    if ("outcome" in resolved) return resolved;
    this.scopeProjectId = resolved.projectId;
    const missing = [query.from, query.to].filter((id) => this.node(id) === undefined);
    if (missing.length > 0) {
      return {
        outcome: "graph_path",
        found: false,
        steps: [],
        searchedNodes: 0,
        reason: `節點不在這個範圍內（不存在、已作廢，或不屬於記錄中的專案）：${missing.join("、")}`,
        completeness: COMPLETE,
      };
    }
    return this.search(query.from, query.to);
  }

  private resolveScope(query: GraphPathQuery): { projectId?: string } | GraphSkippedResult {
    let projectId = query.projectId;
    if (query.projectRoot) {
      const decision = this.scope.checkProjectRoot(query.projectRoot);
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
      projectId = decision.project.id;
    }
    if (projectId) {
      if (!this.scope.getProjectById(projectId)) return { projectId };
      const decision = this.scope.checkProjectById(projectId);
      if (!decision.allowed || !decision.project) {
        return {
          outcome: "skipped",
          projectRoot: decision.canonicalRoot,
          projectStatus: decision.projectStatus,
          reason: decision.reason ?? "Project recording is not enabled.",
        };
      }
    }
    return { projectId };
  }

  private search(fromId: string, toId: string): GraphPathResult {
    const budget = this.budget;
    const forward = newSide(fromId);
    const backward = newSide(toId);
    const meter: ReadMeter = { remaining: budget.maxEdges };
    let scanned = 0;
    let shared = fromId === toId ? 1 : 0;
    let best: { node: string; length: number } | undefined = fromId === toId ? { node: fromId, length: 0 } : undefined;
    const discovered = () => forward.reached.size + backward.reached.size - shared;
    const proven = () => best !== undefined && best.length <= forward.closed + backward.closed + 1;
    // The window of each budget that cut a side: the candidate meter against maxEdges, the file scan against its own.
    const partial = (): Completeness => {
      const cuts = new Set([forward.cut, backward.cut]);
      const windows: UnresumableWindow[] = [];
      if (cuts.has("meter"))
        windows.push({
          window: "graph.pathSearch",
          examined: budget.maxEdges - meter.remaining,
          limit: budget.maxEdges,
        });
      if (cuts.has("scan"))
        windows.push({ window: "graph.pathSearch.scan", examined: scanned, limit: budget.maxScannedSessions });
      const [first, ...rest] = windows as [UnresumableWindow, ...UnresumableWindow[]];
      return {
        state: "partial",
        reason: "work_budget",
        unresumable: first,
        ...(rest.length > 0 ? { alsoUnresumable: rest } : {}),
      };
    };
    // Level by level, always from the side with fewer nodes waiting (a project that holds every Session waits behind a
    // file that only a few Sessions changed); a side the budget cut stops and the other goes on. The choice of side does
    // not enter the proof.
    for (;;) {
      if (proven()) return this.path(forward, backward, best!.node, discovered(), COMPLETE);
      // A side with every level expanded and nothing left to expand holds its whole component with exact distances, so
      // the best meeting is exact and no meeting means no path.
      if (forward.frontier.length === 0 || backward.frontier.length === 0) {
        if (best) return this.path(forward, backward, best.node, discovered(), COMPLETE);
        return {
          outcome: "graph_path",
          found: false,
          steps: [],
          searchedNodes: discovered(),
          reason: "在已記錄的關係中找不到連結這兩個節點的路徑。",
          completeness: COMPLETE,
        };
      }
      const side = this.cheaperSide([forward, backward].filter((candidate) => !candidate.cut));
      if (!side) break;
      const other = side === forward ? backward : forward;
      const next: string[] = [];
      for (const current of side.frontier) {
        const reserve = this.scanCost(current);
        if (scanned + reserve > budget.maxScannedSessions) {
          side.cut = "scan";
          break;
        }
        scanned += reserve;
        // Breadth-first search needs every neighbour of a node, so only the meter bounds the read.
        const read = readBounded(this.candidates(current), {
          accept: (candidate: Candidate) => candidate ?? undefined,
          limit: METER_ONLY,
          meter,
        });
        const depth = side.reached.get(current)!.depth + 1;
        for (const { next: node, edge } of read.items) {
          if (side.reached.has(node)) continue;
          const there = other.reached.get(node);
          side.reached.set(node, { previous: current, edge, depth });
          next.push(node);
          if (!there) continue;
          shared += 1;
          if (best === undefined || depth + there.depth < best.length) best = { node, length: depth + there.depth };
          if (proven()) return this.path(forward, backward, best.node, discovered(), COMPLETE);
        }
        if (read.state !== "ended") {
          side.cut = "meter";
          break;
        }
      }
      if (side.cut) continue;
      side.closed += 1;
      side.frontier = next;
    }
    if (best) {
      return {
        ...this.path(forward, backward, best.node, discovered(), partial()),
        reason: "這條路徑存在，但搜尋在證明它最短之前就達到工作上限；可能有更短的路徑，請縮小專案範圍再查。",
      };
    }
    return {
      outcome: "graph_path",
      found: false,
      steps: [],
      searchedNodes: discovered(),
      reason:
        "搜尋在讀完所有關係前就達到工作上限；沒有看到的關係可能連結這兩個節點，不能當成兩者沒有關係，請縮小專案範圍再查。",
      completeness: partial(),
    };
  }

  /** The path through `meeting`, which both sides reached: forward from `from`, then backward to `to`. */
  private path(
    forward: SearchSide,
    backward: SearchSide,
    meeting: string,
    searchedNodes: number,
    completeness: Completeness,
  ): GraphPathResult {
    const steps: GraphPathStep[] = [];
    for (let current = meeting; forward.reached.get(current)!.depth > 0;) {
      const { previous, edge } = forward.reached.get(current)!;
      const from = this.node(previous)!;
      const to = this.node(current)!;
      steps.unshift({ from, to, edge, reason: stepReason(edge, from, to) });
      current = previous;
    }
    for (let current = meeting; backward.reached.get(current)!.depth > 0;) {
      const { previous, edge } = backward.reached.get(current)!;
      const from = this.node(current)!;
      const to = this.node(previous)!;
      steps.push({ from, to, edge, reason: stepReason(edge, from, to) });
      current = previous;
    }
    return { outcome: "graph_path", found: true, steps, searchedNodes, completeness };
  }

  /** The side to expand next: the one whose waiting nodes will add the fewest new nodes (a project adds all its Sessions). */
  private cheaperSide(sides: SearchSide[]): SearchSide | undefined {
    const weight = (side: SearchSide): number => side.frontier.reduce((sum, id) => sum + this.expansionSize(id), 0);
    return sides.reduce<SearchSide | undefined>(
      (cheapest, side) => (cheapest === undefined || weight(side) < weight(cheapest) ? side : cheapest),
      undefined,
    );
  }

  private expansionSize(nodeId: string): number {
    const parsed = parseNodeId(nodeId);
    return parsed?.kind === "project" ? this.liveSessionCount(parsed.parts[0]!) : 1;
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
              metadata: { rootPath: row.root_path, status: row.status },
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
        if (!this.inScope(projectId)) return undefined;
        // A file node exists when a live Session of a tracked project changed it.
        const row = this.db
          .prepare(
            `SELECT 1 AS found FROM ${LIVE_SESSIONS_OF_PROJECT}
             WHERE s.project_id = ? AND s.voided_at IS NULL
               AND EXISTS (SELECT 1 FROM json_each(${CHANGED_FILES_ARRAY_SQL}) f WHERE f.value = ?) LIMIT 1`,
          )
          .get(projectId, path);
        return row ? { id, kind: "file", label: path, projectId, metadata: { path } } : undefined;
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

  private session(id: string) {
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
          changedFiles: parseChangedFiles(row.changed_files_json),
          verificationStatus:
            parseJson<VerificationSummary | undefined>(row.verification_json, undefined)?.status ?? "not_supplied",
        }
      : undefined;
  }

  /** Session rows a node's expansion scans beyond its candidates: a file's Sessions are found by scanning its project. */
  private scanCost(nodeId: string): number {
    const parsed = parseNodeId(nodeId);
    return parsed?.kind === "file" ? this.liveSessionCount(parsed.parts[0]!) : 0;
  }

  private liveSessionCount(projectId: string): number {
    const cached = this.sessionCounts.get(projectId);
    if (cached !== undefined) return cached;
    const count = (
      this.db
        .prepare(`SELECT COUNT(*) AS n FROM ${LIVE_SESSIONS_OF_PROJECT} WHERE s.project_id = ? AND s.voided_at IS NULL`)
        .get(projectId) as { n: number }
    ).n;
    this.sessionCounts.set(projectId, count);
    return count;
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
  private *candidates(id: string): Generator<Candidate> {
    const parsed = parseNodeId(id);
    if (!parsed) return;
    if (parsed.kind === "project") {
      const projectId = parsed.parts[0]!;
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
      return;
    }
    if (parsed.kind === "session") {
      const session = this.session(parsed.parts[0]!);
      if (!session) return;
      for (const file of session.changedFiles) {
        const fileId = `file:${session.projectId}:${file}`;
        yield {
          next: fileId,
          edge: recorded({ id: `changed-file:${session.id}:${file}`, from: id, to: fileId, kind: "changed_file" }),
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
      return;
    }
    if (parsed.kind === "file") {
      const [projectId, path] = parsed.parts as [string, string];
      for (const row of this.db
        .prepare(
          `SELECT s.id FROM ${LIVE_SESSIONS_OF_PROJECT}
            WHERE s.project_id = ? AND s.voided_at IS NULL
              AND EXISTS (SELECT 1 FROM json_each(${CHANGED_FILES_ARRAY_SQL}) f WHERE f.value = ?)
            ORDER BY s.completed_at DESC, s.walk_seq DESC`,
        )
        .iterate(projectId, path) as Iterable<{ id: string }>) {
        yield {
          next: `session:${row.id}`,
          edge: recorded({
            id: `changed-file:${row.id}:${path}`,
            from: `session:${row.id}`,
            to: id,
            kind: "changed_file",
          }),
        };
      }
      return;
    }
    if (parsed.kind === "knowledge") {
      const node = this.node(id);
      if (!node) return;
      const parentId = this.parentOfKnowledge(parsed.parts[0]!, node);
      yield {
        next: parentId,
        edge: recorded({
          id: `has-knowledge:${parentId}:${parsed.parts[0]}`,
          from: parentId,
          to: id,
          kind: "has_knowledge",
        }),
      };
      return;
    }
    const node = this.node(id);
    if (node?.sessionId) {
      yield {
        next: `session:${node.sessionId}`,
        edge: recorded({
          id: `has-evidence:${node.sessionId}:${parsed.parts[0]}`,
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
