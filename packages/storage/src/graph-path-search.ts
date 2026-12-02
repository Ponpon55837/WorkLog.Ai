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
import { COMPLETE } from "@work-intelligence/core";
import { truncateText } from "@work-intelligence/shared";
import { stepReason } from "./graph-derivation.js";
import { parseChangedFiles, parseJson } from "./session-record-codecs.js";
import { LIVE_LINK_SQL } from "./query/validity.js";

/** Work a recorded-relation path search may do: nodes it discovers, relations it follows, Session rows it scans for a file. */
const PATH_SEARCH_BUDGET = { maxNodes: 500, maxEdges: 1_000, maxScannedSessions: 20_000 } as const;

export interface PathSearchScope {
  checkProjectRoot(projectRoot: string): PolicyDecision;
  checkProjectById(projectId: string): PolicyDecision;
  getProjectById(projectId: string): ProjectRecord | undefined;
}

interface Neighbour {
  edge: GraphEdge;
  next: string;
}

interface SearchSide {
  /** Every node this side reached, with the node it came from and its distance from this side's start. */
  reached: Map<string, { previous: string; edge: GraphEdge; depth: number }>;
  /** Reached nodes whose neighbours have not been read yet. */
  frontier: string[];
  /** Some neighbours of a node of this side were not read (a clipped read, or the work budget ended a level). */
  clipped: boolean;
}

function newSide(start: string): SearchSide {
  return {
    reached: new Map([[start, { previous: start, edge: undefined as unknown as GraphEdge, depth: 0 }]]),
    frontier: [start],
    clipped: false,
  };
}

interface Expansion {
  neighbours: Neighbour[];
  /** More rows matched than the caller asked for. */
  cut: boolean;
}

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
 * Breadth-first search over the recorded relations, reading each node's neighbours from SQL when it is reached instead of
 * building the page-shaped graph first. A relay Session is therefore found wherever it sits in the project's history.
 * The search stops at PATH_SEARCH_BUDGET and then says so; only a search that ran out of neighbours answers "no path".
 */
export class GraphPathSearch {
  private readonly nodes = new Map<string, GraphNode | null>();
  private readonly sessionCounts = new Map<string, number>();
  private scopeProjectId: string | undefined;

  public constructor(
    private readonly db: DatabaseSync,
    private readonly scope: PathSearchScope,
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
    const budget = PATH_SEARCH_BUDGET;
    const forward = newSide(fromId);
    const backward = newSide(toId);
    let edgesFollowed = 0;
    let scanned = 0;
    let budgetHit = false;
    let exhausted = false;
    let meeting: string | undefined = fromId === toId ? fromId : undefined;
    const discovered = () => forward.reached.size + backward.reached.size - this.overlap(forward, backward);
    // Level by level, always from the side with fewer nodes waiting (a project that holds every Session waits behind a file
    // that only a few Sessions changed). A level is finished before the sides are compared again, so when no read was clipped
    // the first meeting is on a shortest path; after a clipped read the path is real but may not be the shortest. A side that
    // runs out of nodes without a clipped read proves there is no path, whatever the other side holds.
    while (meeting === undefined && !budgetHit) {
      const side = this.cheaperSide(forward, backward);
      if (side === undefined) break;
      const other = side === forward ? backward : forward;
      const level = side.frontier;
      side.frontier = [];
      let best: { node: string; length: number } | undefined;
      for (const current of level) {
        const expansion = this.expand(current, budget.maxNodes - discovered() + 1, () => {
          const cost = this.projectSessionCount(current);
          if (scanned + cost > budget.maxScannedSessions) return false;
          scanned += cost;
          return true;
        });
        if (expansion === undefined) {
          budgetHit = true;
          side.clipped = true;
          break;
        }
        if (expansion.cut) side.clipped = true;
        for (const { next, edge } of expansion.neighbours) {
          if (side.reached.has(next)) continue;
          const meetsOther = other.reached.has(next);
          edgesFollowed += 1;
          if (!meetsOther && (discovered() >= budget.maxNodes || edgesFollowed > budget.maxEdges)) {
            budgetHit = true;
            side.clipped = true;
            break;
          }
          side.reached.set(next, { previous: current, edge, depth: side.reached.get(current)!.depth + 1 });
          if (meetsOther) {
            const length = side.reached.get(next)!.depth + other.reached.get(next)!.depth;
            if (best === undefined || length < best.length) best = { node: next, length };
          } else {
            side.frontier.push(next);
          }
        }
        if (budgetHit && best === undefined) break;
      }
      if (best !== undefined) {
        meeting = best.node;
        budgetHit = false;
      } else if (side.frontier.length === 0 && !side.clipped) {
        // This side read every neighbour of everything it reached and never met the other: no path exists.
        exhausted = true;
        break;
      }
    }
    if (meeting === undefined) {
      const incomplete = budgetHit || !exhausted;
      const completeness: Completeness = incomplete
        ? {
            state: "partial",
            reason: "work_budget",
            unresumable: { window: "graph.pathSearch", examined: discovered(), limit: budget.maxNodes },
          }
        : COMPLETE;
      return {
        outcome: "graph_path",
        found: false,
        steps: [],
        searchedNodes: discovered(),
        reason: incomplete
          ? "搜尋在讀完所有關係前就達到工作上限；沒有看到的關係可能連結這兩個節點，不能當成兩者沒有關係，請縮小專案範圍再查。"
          : "在已記錄的關係中找不到連結這兩個節點的路徑。",
        completeness,
      };
    }
    const steps: GraphPathStep[] = [];
    for (let current = meeting; current !== fromId;) {
      const { previous, edge } = forward.reached.get(current)!;
      const from = this.node(previous)!;
      const to = this.node(current)!;
      steps.unshift({ from, to, edge, reason: stepReason(edge, from, to) });
      current = previous;
    }
    for (let current = meeting; current !== toId;) {
      const { previous, edge } = backward.reached.get(current)!;
      const from = this.node(current)!;
      const to = this.node(previous)!;
      steps.push({ from, to, edge, reason: stepReason(edge, from, to) });
      current = previous;
    }
    return { outcome: "graph_path", found: true, steps, searchedNodes: discovered(), completeness: COMPLETE };
  }

  private overlap(a: SearchSide, b: SearchSide): number {
    let shared = 0;
    for (const id of a.reached.keys()) if (b.reached.has(id)) shared += 1;
    return shared;
  }

  /** The side to expand next: the one whose waiting nodes will add the fewest new nodes (a project adds all its Sessions). */
  private cheaperSide(a: SearchSide, b: SearchSide): SearchSide | undefined {
    const weight = (side: SearchSide): number =>
      side.frontier.length === 0
        ? Number.POSITIVE_INFINITY
        : side.frontier.reduce((sum, id) => sum + this.expansionSize(id), 0);
    const [wa, wb] = [weight(a), weight(b)];
    if (wa === Number.POSITIVE_INFINITY && wb === Number.POSITIVE_INFINITY) return undefined;
    return wa <= wb ? a : b;
  }

  private expansionSize(nodeId: string): number {
    const parsed = parseNodeId(nodeId);
    return parsed?.kind === "project" ? this.liveSessionCount(parsed.parts[0]!) : 1;
  }

  private scopeSql(alias = "p"): { sql: string; parameters: string[] } {
    return this.scopeProjectId
      ? { sql: `${alias}.status = 'tracked' AND ${alias}.id = ?`, parameters: [this.scopeProjectId] }
      : { sql: `${alias}.status = 'tracked'`, parameters: [] };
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
    const scope = this.scopeSql();
    switch (parsed.kind) {
      case "project": {
        const row = this.db
          .prepare(`SELECT p.id, p.name, p.root_path, p.status FROM projects p WHERE p.id = ? AND ${scope.sql}`)
          .get(parsed.parts[0]!, ...scope.parameters) as
          { id: string; name: string; root_path: string; status: string } | undefined;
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
        if (this.scopeProjectId && projectId !== this.scopeProjectId) return undefined;
        // A file node exists when a live Session of a tracked project changed it.
        const row = this.db
          .prepare(
            `SELECT 1 AS found FROM sessions s JOIN projects p ON p.id = s.project_id
             WHERE s.project_id = ? AND p.status = 'tracked' AND s.voided_at IS NULL
               AND EXISTS (SELECT 1 FROM json_each(${CHANGED_FILES_ARRAY_SQL}) f WHERE f.value = ?) LIMIT 1`,
          )
          .get(projectId, path);
        return row ? { id, kind: "file", label: path, projectId, metadata: { path } } : undefined;
      }
      case "knowledge": {
        const row = this.db
          .prepare(
            `SELECT k.id, k.project_id, k.session_id, k.kind, k.title, k.status, k.tags_json
             FROM knowledge k JOIN projects p ON p.id = k.project_id
             WHERE k.id = ? AND k.status = 'active' AND ${scope.sql}`,
          )
          .get(parsed.parts[0]!, ...scope.parameters) as KnowledgeNodeRow | undefined;
        return row ? this.knowledgeNode(row) : undefined;
      }
      default: {
        const row = this.db
          .prepare(
            `SELECT e.id, e.session_id, e.project_id, e.kind, e.reference, e.summary, e.captured_at
             FROM evidence e JOIN sessions s ON s.id = e.session_id JOIN projects p ON p.id = s.project_id
             WHERE e.id = ? AND s.voided_at IS NULL AND e.voided_at IS NULL AND ${scope.sql}`,
          )
          .get(parsed.parts[0]!, ...scope.parameters) as EvidenceNodeRow | undefined;
        return row ? this.evidenceNode(row) : undefined;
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
    const scope = this.scopeSql();
    const row = this.db
      .prepare(
        `SELECT s.id, s.project_id, s.title, s.completed_at, s.changed_files_json, s.verification_json
         FROM sessions s JOIN projects p ON p.id = s.project_id
         WHERE s.id = ? AND s.voided_at IS NULL AND ${scope.sql}`,
      )
      .get(id, ...scope.parameters) as SessionNodeRow | undefined;
    return row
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

  private projectSessionCount(nodeId: string): number {
    const parsed = parseNodeId(nodeId);
    return parsed?.kind === "file" ? this.liveSessionCount(parsed.parts[0]!) : 0;
  }

  private liveSessionCount(projectId: string): number {
    const cached = this.sessionCounts.get(projectId);
    if (cached !== undefined) return cached;
    const count = (
      this.db
        .prepare("SELECT COUNT(*) AS n FROM sessions WHERE project_id = ? AND voided_at IS NULL")
        .get(projectId) as { n: number }
    ).n;
    this.sessionCounts.set(projectId, count);
    return count;
  }

  /**
   * Neighbours of a node, concrete relations first and "project contains Session" last: a project touches every Session, so
   * walking through it explains little. `reserveScan` is asked before a file's Sessions are scanned and says no when the
   * scan budget is spent. `cap` bounds how many rows one expansion reads.
   */
  private expand(id: string, cap: number, reserveScan: () => boolean): Expansion | undefined {
    const parsed = parseNodeId(id);
    if (!parsed) return { neighbours: [], cut: false };
    const concrete: Neighbour[] = [];
    const contains: Neighbour[] = [];
    let cut = false;
    const limit = Math.max(cap, 1) + 1;
    const clip = <T>(rows: T[]): T[] => {
      if (rows.length > limit - 1) cut = true;
      return rows.slice(0, limit - 1);
    };
    const scope = this.scopeSql();
    if (parsed.kind === "project") {
      const projectId = parsed.parts[0]!;
      const sessions = this.db
        .prepare(
          `SELECT s.id FROM sessions s JOIN projects p ON p.id = s.project_id
           WHERE s.project_id = ? AND s.voided_at IS NULL AND ${scope.sql}
           ORDER BY s.completed_at DESC, s.id DESC LIMIT ?`,
        )
        .all(projectId, ...scope.parameters, limit) as Array<{ id: string }>;
      for (const row of clip(sessions)) {
        contains.push({
          next: `session:${row.id}`,
          edge: recorded({
            id: `contains:${projectId}:${row.id}`,
            from: id,
            to: `session:${row.id}`,
            kind: "contains",
          }),
        });
      }
      const rows = this.db
        .prepare(
          `SELECT k.id FROM knowledge k JOIN projects p ON p.id = k.project_id
           WHERE k.project_id = ? AND k.status = 'active' AND ${scope.sql}
             AND (k.session_id IS NULL OR NOT EXISTS (
               SELECT 1 FROM sessions s WHERE s.id = k.session_id AND s.voided_at IS NULL))
           ORDER BY k.updated_at DESC, k.id DESC LIMIT ?`,
        )
        .all(projectId, ...scope.parameters, limit) as Array<{ id: string }>;
      for (const row of clip(rows)) {
        concrete.push(this.knowledgeEdge(row.id, id));
      }
    } else if (parsed.kind === "session") {
      const session = this.session(parsed.parts[0]!);
      if (!session) return { neighbours: [], cut: false };
      for (const file of session.changedFiles) {
        const fileId = `file:${session.projectId}:${file}`;
        concrete.push({
          next: fileId,
          edge: recorded({ id: `changed-file:${session.id}:${file}`, from: id, to: fileId, kind: "changed_file" }),
        });
      }
      const knowledge = this.db
        .prepare(
          `SELECT k.id FROM knowledge k WHERE k.session_id = ? AND k.status = 'active'
           ORDER BY k.updated_at DESC, k.id DESC LIMIT ?`,
        )
        .all(session.id, limit) as Array<{ id: string }>;
      for (const row of clip(knowledge)) concrete.push(this.knowledgeEdge(row.id, id));
      const evidence = this.db
        .prepare(
          `SELECT e.id FROM evidence e WHERE e.session_id = ? AND e.voided_at IS NULL
           ORDER BY e.captured_at ASC, e.id ASC LIMIT ?`,
        )
        .all(session.id, limit) as Array<{ id: string }>;
      for (const row of clip(evidence)) {
        concrete.push({
          next: `evidence:${row.id}`,
          edge: recorded({
            id: `has-evidence:${session.id}:${row.id}`,
            from: id,
            to: `evidence:${row.id}`,
            kind: "has_evidence",
          }),
        });
      }
      const links = this.db
        .prepare(
          `SELECT l.session_id, l.related_session_id FROM session_links l
           WHERE (l.session_id = ? OR l.related_session_id = ?) AND ${LIVE_LINK_SQL("l")} LIMIT ?`,
        )
        .all(session.id, session.id, limit) as Array<{ session_id: string; related_session_id: string }>;
      for (const link of clip(links)) {
        const otherId = link.session_id === session.id ? link.related_session_id : link.session_id;
        if (this.node(`session:${otherId}`) === undefined) continue;
        concrete.push({
          next: `session:${otherId}`,
          edge: recorded({
            id: `session_link:${link.session_id}:${link.related_session_id}`,
            from: `session:${link.related_session_id}`,
            to: `session:${link.session_id}`,
            kind: "session_link",
          }),
        });
      }
      contains.push({
        next: `project:${session.projectId}`,
        edge: recorded({
          id: `contains:${session.projectId}:${session.id}`,
          from: `project:${session.projectId}`,
          to: id,
          kind: "contains",
        }),
      });
    } else if (parsed.kind === "file") {
      if (!reserveScan()) return undefined;
      const [projectId, path] = parsed.parts as [string, string];
      const rows = this.db
        .prepare(
          `SELECT s.id FROM sessions s JOIN projects p ON p.id = s.project_id
           WHERE s.project_id = ? AND s.voided_at IS NULL AND ${scope.sql}
             AND EXISTS (SELECT 1 FROM json_each(${CHANGED_FILES_ARRAY_SQL}) f WHERE f.value = ?)
           ORDER BY s.completed_at DESC, s.id DESC LIMIT ?`,
        )
        .all(projectId, ...scope.parameters, path, limit) as Array<{ id: string }>;
      for (const row of clip(rows)) {
        concrete.push({
          next: `session:${row.id}`,
          edge: recorded({
            id: `changed-file:${row.id}:${path}`,
            from: `session:${row.id}`,
            to: id,
            kind: "changed_file",
          }),
        });
      }
    } else if (parsed.kind === "knowledge") {
      const node = this.node(id);
      if (node) {
        const parentId = this.parentOfKnowledge(node);
        concrete.push({
          next: parentId,
          edge: recorded({
            id: `has-knowledge:${parentId}:${parsed.parts[0]}`,
            from: parentId,
            to: id,
            kind: "has_knowledge",
          }),
        });
      }
    } else {
      const node = this.node(id);
      if (node?.sessionId) {
        concrete.push({
          next: `session:${node.sessionId}`,
          edge: recorded({
            id: `has-evidence:${node.sessionId}:${parsed.parts[0]}`,
            from: `session:${node.sessionId}`,
            to: id,
            kind: "has_evidence",
          }),
        });
      }
    }
    return { neighbours: [...concrete, ...contains], cut };
  }

  private parentOfKnowledge(node: GraphNode): string {
    return node.sessionId && this.node(`session:${node.sessionId}`)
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
