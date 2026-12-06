import type { DatabaseSync } from "node:sqlite";
import type {
  Completeness,
  GraphEdge,
  GraphNode,
  GraphNodeTotals,
  GraphPathQuery,
  GraphPathResult,
  GraphQuery,
  GraphQueryResult,
  GraphResult,
  GraphSkippedResult,
  KnowledgeKind,
  KnowledgeRecord,
  KnowledgeStatus,
  PolicyDecision,
  ProjectRecord,
  VerificationSummary,
} from "@work-intelligence/core";
import { COMPLETE } from "@work-intelligence/core";
import { truncateText } from "@work-intelligence/shared";
import { coChangedEdges, shortestPath } from "./graph-derivation.js";
import { GraphPathSearch } from "./graph-path-search.js";
import { parseChangedFiles, parseJson } from "./session-record-codecs.js";
import { LIVE_LINK_SQL } from "./query/validity.js";

type GraphKnowledgeRow = {
  id: string;
  project_id: string;
  project_name: string | null;
  session_id: string | null;
  idempotency_key: string;
  kind: KnowledgeKind;
  title: string;
  body: string;
  tags_json: string;
  references_json: string;
  status: KnowledgeStatus;
  created_at: string;
  updated_at: string;
};

type GraphEvidenceRow = {
  id: string;
  session_id: string;
  project_id: string;
  kind: string;
  reference: string;
  summary: string | null;
  captured_at: string;
  session_title: string;
  project_name: string | null;
};

type GraphSessionRow = {
  id: string;
  project_id: string;
  title: string;
  completed_at: string;
  changed_files_json: string;
  verification_json: string | null;
};

interface GraphSession {
  id: string;
  projectId: string;
  title: string;
  completedAt: string;
  changedFiles: string[];
  verificationStatus: string;
}

function toGraphSession(row: GraphSessionRow): GraphSession {
  return {
    id: row.id,
    projectId: row.project_id,
    title: row.title,
    completedAt: row.completed_at,
    changedFiles: parseChangedFiles(row.changed_files_json),
    verificationStatus:
      parseJson<VerificationSummary | undefined>(row.verification_json, undefined)?.status ?? "not_supplied",
  };
}

/** `[]` for legacy rows whose JSON is malformed or not an array. */
const CHANGED_FILES_ARRAY_SQL = `CASE WHEN json_valid(s.changed_files_json)
    THEN CASE WHEN json_type(s.changed_files_json) = 'array' THEN s.changed_files_json ELSE '[]' END
    ELSE '[]' END`;

interface GraphBuilderDependencies {
  listProjects(): ProjectRecord[];
  getProjectById(projectId: string): ProjectRecord | undefined;
  checkProjectRoot(projectRoot: string): PolicyDecision;
  checkProjectById(projectId: string): PolicyDecision;
  toKnowledge(row: GraphKnowledgeRow): KnowledgeRecord;
}

type RecordedEdge = Omit<GraphEdge, "provenance" | "reason">;
type RecordedGraphResult = (Omit<GraphResult, "edges"> & { edges: RecordedEdge[] }) | GraphSkippedResult;

const GRAPH_CURSOR_VERSION = 2;
const DEFAULT_CO_CHANGE_SESSIONS = 3;
const PATH_SEARCH_LIMITS = { maxNodes: 500, maxEdges: 1_000 };
/** The path search reads as many Sessions per project as a graph read allows, so a relay older than the newest 50 is still seen. */
const PATH_SEARCH_SESSION_LIMIT = 200;

type GraphCursorPhase = "projects" | "sessions" | "project_knowledge";

interface DecodedGraphCursor {
  version: number;
  phase: GraphCursorPhase;
  projectOffset: number;
  sessionOffset: number;
  relationOffset: number;
  scope: string;
}

function graphCursorScope(options: GraphQuery): string {
  return JSON.stringify([options.projectRoot ?? "", options.projectId ?? ""]);
}

function encodeGraphCursor(cursor: Omit<DecodedGraphCursor, "version" | "scope">, scope: string): string {
  return Buffer.from(JSON.stringify({ version: GRAPH_CURSOR_VERSION, ...cursor, scope }), "utf8").toString("base64url");
}

const GRAPH_PHASE_ORDER: Readonly<Record<GraphCursorPhase, number>> = {
  projects: 0,
  sessions: 1,
  project_knowledge: 2,
};

/** A graph page's position: its phase, then the three offsets, compared in that order. */
function graphPosition(cursor: Omit<DecodedGraphCursor, "version" | "scope">): number[] {
  return [GRAPH_PHASE_ORDER[cursor.phase], cursor.projectOffset, cursor.sessionOffset, cursor.relationOffset];
}

/**
 * The cursor of the next graph page, which must lie strictly after the position the request resumed from (none for a
 * first page): a page that did not move would make a client ask for it again without end, so that throws instead.
 */
function resumeGraphCursor(
  next: Omit<DecodedGraphCursor, "version" | "scope">,
  from: DecodedGraphCursor | undefined,
  scope: string,
): string {
  if (from !== undefined) {
    const [after, before] = [graphPosition(next), graphPosition(from)];
    const index = after.findIndex((value, position) => value !== before[position]);
    if (index < 0 || after[index]! < before[index]!)
      throw new Error("A graph page did not move past the position it was asked to resume from.");
  }
  return encodeGraphCursor(next, scope);
}

function decodeGraphCursor(value: string | undefined, scope: string): DecodedGraphCursor | undefined {
  if (!value) {
    return undefined;
  }
  try {
    const parsed = JSON.parse(Buffer.from(value, "base64url").toString("utf8")) as Partial<DecodedGraphCursor>;
    if (
      parsed.version !== GRAPH_CURSOR_VERSION ||
      parsed.scope !== scope ||
      !parsed.phase ||
      !["projects", "sessions", "project_knowledge"].includes(parsed.phase) ||
      typeof parsed.projectOffset !== "number" ||
      !Number.isInteger(parsed.projectOffset) ||
      parsed.projectOffset < 0 ||
      typeof parsed.sessionOffset !== "number" ||
      !Number.isInteger(parsed.sessionOffset) ||
      parsed.sessionOffset < 0 ||
      typeof parsed.relationOffset !== "number" ||
      !Number.isInteger(parsed.relationOffset) ||
      parsed.relationOffset < 0
    ) {
      return undefined;
    }
    return parsed as DecodedGraphCursor;
  } catch {
    return undefined;
  }
}

function addSessionLinkEdges(
  links: ReadonlyArray<{ session_id: string; related_session_id: string }>,
  addEdge: (edge: RecordedEdge) => void,
): void {
  for (const link of links) {
    addEdge({
      id: `session_link:${link.session_id}:${link.related_session_id}`,
      from: `session:${link.related_session_id}`,
      to: `session:${link.session_id}`,
      kind: "session_link",
    });
  }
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
    const edges: GraphEdge[] = result.edges.map((edge) => ({ ...edge, provenance: "recorded" }));
    if (options.includeDerived) {
      edges.push(...this.derivedEdges(result.nodes, options.coChangeMinSessions ?? DEFAULT_CO_CHANGE_SESSIONS));
    }
    return { ...result, edges };
  }

  public findPath(query: GraphPathQuery): GraphPathResult {
    if (!query.includeDerived) {
      // Recorded relations are walked straight from the database, so a relay Session older than any display window is found.
      return new GraphPathSearch(this.db, this.dependencies).run(query);
    }
    // Derived co-change edges are computed over the loaded files only, so that mode keeps the bounded graph (Phase 2).
    const graph = this.build({
      projectRoot: query.projectRoot,
      projectId: query.projectId,
      includeDerived: query.includeDerived,
      limit: PATH_SEARCH_SESSION_LIMIT,
      ...PATH_SEARCH_LIMITS,
    });
    if (graph.outcome !== "graph") {
      return graph;
    }
    // A negative answer is only "no path exists" when the search saw the whole scoped graph.
    const seenAll = !graph.truncation.nodesTruncated && !graph.truncation.edgesTruncated;
    const notSeenAll: Completeness = seenAll
      ? COMPLETE
      : {
          state: "partial",
          reason: "scan_window",
          unresumable: graph.truncation.nodesTruncated
            ? { window: "graph.pathDerived", examined: graph.nodes.length, limit: PATH_SEARCH_LIMITS.maxNodes }
            : { window: "graph.pathDerived", examined: graph.edges.length, limit: PATH_SEARCH_LIMITS.maxEdges },
        };
    const partialReason =
      "；搜尋只涵蓋每個專案最近的紀錄與有限的節點和邊，較早的紀錄可能沒被看到，不能當成兩者沒有關係。";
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
    const cursorRequested = options.cursor !== undefined || options.pageSize !== undefined;
    const cursorScope = graphCursorScope(options);
    const decodedCursor = decodeGraphCursor(options.cursor, cursorScope);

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
      if (!project) {
        return {
          outcome: "graph",
          projects: [],
          nodes: [],
          edges: [],
          totalNodes: 0,
          totalEdges: 0,
          totalNodesByKind: { project: 0, session: 0, knowledge: 0, evidence: 0, file: 0 },
          sourceProjectIds: [],
          sourceSessionIds: [],
          truncation: {
            nodeLimit: Math.min(Math.max(options.maxNodes ?? 180, 1), 500),
            edgeLimit: Math.min(Math.max(options.maxEdges ?? 360, 1), 1_000),
            nodesTruncated: false,
            edgesTruncated: false,
          },
        };
      }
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

    const projects = scopedProject
      ? [scopedProject]
      : this.dependencies.listProjects().filter((project) => project.status === "tracked");
    const projectScopeClause = scopedProject ? "AND p.id = ?" : "";
    const projectScopeParameters = scopedProject ? [scopedProject.id] : [];
    const sessionScopeSql = `FROM sessions s
             JOIN projects p ON p.id = s.project_id
             WHERE p.status = 'tracked'
               AND s.voided_at IS NULL
               ${projectScopeClause}`;
    const sessionIdsInScope = new Set(
      projects.length
        ? (
            this.db.prepare(`SELECT s.id ${sessionScopeSql}`).all(...projectScopeParameters) as Array<{ id: string }>
          ).map((row) => row.id)
        : [],
    );
    const sessionTotals = projects.length
      ? (this.db
          .prepare(
            `SELECT COUNT(*) AS session_count,
                    COALESCE(SUM(json_array_length(${CHANGED_FILES_ARRAY_SQL})), 0) AS changed_file_count
             ${sessionScopeSql}`,
          )
          .get(...projectScopeParameters) as { session_count: number; changed_file_count: number })
      : { session_count: 0, changed_file_count: 0 };
    const distinctFileCount = projects.length
      ? (
          this.db
            .prepare(
              `SELECT COUNT(*) AS count FROM (
                 SELECT DISTINCT s.project_id, f.value
                 ${sessionScopeSql.replace("WHERE", `, json_each(${CHANGED_FILES_ARRAY_SQL}) f WHERE`)}
               )`,
            )
            .get(...projectScopeParameters) as { count: number }
        ).count
      : 0;
    const totalSessions = sessionTotals.session_count;
    const knowledgeRows = projects.length
      ? (
          this.db
            .prepare(
              `SELECT k.*, p.name AS project_name
             FROM knowledge k
             JOIN projects p ON p.id = k.project_id
             WHERE p.status = 'tracked'
               AND k.status = 'active'
               ${projectScopeClause}
             ORDER BY k.updated_at DESC, k.walk_seq DESC`,
            )
            .all(...projectScopeParameters) as GraphKnowledgeRow[]
        ).map(this.dependencies.toKnowledge)
      : [];
    const evidenceRows = projects.length
      ? (this.db
          .prepare(
            `SELECT e.*, s.title AS session_title, p.name AS project_name
             FROM evidence e
             JOIN sessions s ON s.id = e.session_id
             JOIN projects p ON p.id = s.project_id
             WHERE p.status = 'tracked'
               AND s.voided_at IS NULL
               AND e.voided_at IS NULL
               ${projectScopeClause}
             ORDER BY e.captured_at ASC, e.id ASC`,
          )
          .all(...projectScopeParameters) as GraphEvidenceRow[])
      : [];

    const sessionLimit = Math.min(Math.max(options.limit ?? 50, 1), 200);
    const windowStart = cursorRequested ? Math.min(decodedCursor?.sessionOffset ?? 0, totalSessions) : 0;
    const sessionWindow: GraphSession[] = projects.length
      ? (
          this.db
            .prepare(
              cursorRequested
                ? `SELECT s.id, s.project_id, s.title, s.completed_at, s.changed_files_json, s.verification_json
                   ${sessionScopeSql}
                   ORDER BY s.completed_at DESC, s.walk_seq DESC
                   LIMIT ? OFFSET ?`
                : `SELECT id, project_id, title, completed_at, changed_files_json, verification_json FROM (
                     SELECT s.id, s.project_id, s.title, s.completed_at, s.changed_files_json, s.verification_json, s.walk_seq,
                            ROW_NUMBER() OVER (PARTITION BY s.project_id ORDER BY s.completed_at DESC, s.walk_seq DESC) AS rank
                     ${sessionScopeSql}
                   ) WHERE rank <= ?
                   ORDER BY completed_at DESC, walk_seq DESC`,
            )
            .all(
              ...projectScopeParameters,
              sessionLimit,
              ...(cursorRequested ? [windowStart] : []),
            ) as GraphSessionRow[]
        ).map(toGraphSession)
      : [];
    const sessionsByProject = new Map<string, GraphSession[]>();
    for (const session of sessionWindow) {
      const sessions = sessionsByProject.get(session.projectId) ?? [];
      sessions.push(session);
      sessionsByProject.set(session.projectId, sessions);
    }
    const knowledgeByProject = new Map<string, KnowledgeRecord[]>();
    for (const item of knowledgeRows) {
      const items = knowledgeByProject.get(item.projectId) ?? [];
      items.push(item);
      knowledgeByProject.set(item.projectId, items);
    }
    const evidenceBySession = new Map<string, GraphEvidenceRow[]>();
    for (const item of evidenceRows) {
      const items = evidenceBySession.get(item.session_id) ?? [];
      items.push(item);
      evidenceBySession.set(item.session_id, items);
    }
    const knowledgeCount = knowledgeRows.length;
    const evidenceCount = evidenceRows.length;
    const totalNodes = projects.length + totalSessions + distinctFileCount + knowledgeCount + evidenceCount;
    const totalNodesByKind: GraphNodeTotals = {
      project: projects.length,
      session: totalSessions,
      knowledge: knowledgeCount,
      evidence: evidenceCount,
      file: distinctFileCount,
    };
    const sessionLinks = (
      this.db
        .prepare(`SELECT l.session_id, l.related_session_id FROM session_links l WHERE ${LIVE_LINK_SQL("l")}`)
        .all() as Array<{
        session_id: string;
        related_session_id: string;
      }>
    ).filter((link) => sessionIdsInScope.has(link.session_id) && sessionIdsInScope.has(link.related_session_id));
    const totalEdges =
      sessionLinks.length + totalSessions + sessionTotals.changed_file_count + knowledgeCount + evidenceCount;
    const nodeLimit = Math.min(
      Math.max(cursorRequested ? (options.pageSize ?? options.maxNodes ?? 180) : (options.maxNodes ?? 180), 1),
      500,
    );
    // At least two so a page always holds a Session's `contains` edge and one relation: the walk never stalls.
    const edgeLimit = Math.min(Math.max(options.maxEdges ?? 360, 2), 1_000);

    if (cursorRequested) {
      const knowledgeBySession = new Map<string, KnowledgeRecord[]>();
      const knownSessionIds = sessionIdsInScope;
      const projectKnowledge = knowledgeRows.filter((item) => !item.sessionId || !knownSessionIds.has(item.sessionId));
      for (const item of knowledgeRows) {
        if (!item.sessionId || !knownSessionIds.has(item.sessionId)) {
          continue;
        }
        const items = knowledgeBySession.get(item.sessionId) ?? [];
        items.push(item);
        knowledgeBySession.set(item.sessionId, items);
      }

      const evidenceBySession = new Map<string, GraphEvidenceRow[]>();
      for (const item of evidenceRows) {
        const items = evidenceBySession.get(item.session_id) ?? [];
        items.push(item);
        evidenceBySession.set(item.session_id, items);
      }

      const pageStartSessionOffset = windowStart;
      let phase: GraphCursorPhase = decodedCursor?.phase ?? "projects";
      let projectOffset = Math.min(decodedCursor?.projectOffset ?? 0, projects.length);
      let sessionOffset = pageStartSessionOffset;
      let relationOffset = Math.max(decodedCursor?.relationOffset ?? 0, 0);
      const nodes: GraphNode[] = [];
      const edges: RecordedEdge[] = [];
      const nodeIds = new Set<string>();
      const edgeIds = new Set<string>();
      const sourceSessionIds: string[] = [];
      const sourceSessionIdSet = new Set<string>();
      let nodesTruncated = false;
      let edgesTruncated = false;
      const addNode = (node: GraphNode): boolean => {
        if (nodeIds.has(node.id)) {
          return true;
        }
        if (nodes.length >= nodeLimit) {
          nodesTruncated = true;
          return false;
        }
        nodeIds.add(node.id);
        nodes.push(node);
        return true;
      };
      // A page ends at the edge limit like it ends at the node limit: the cursor resumes at the relation that did not fit,
      // so no edge is dropped between pages.
      const edgeRoom = (): boolean => {
        if (edges.length < edgeLimit) {
          return true;
        }
        edgesTruncated = true;
        return false;
      };
      const addEdge = (edge: RecordedEdge): void => {
        if (edgeIds.has(edge.id) || !nodeIds.has(edge.from) || !nodeIds.has(edge.to)) {
          return;
        }
        edgeIds.add(edge.id);
        edges.push(edge);
      };
      const addProjectContext = (project: ProjectRecord): void => {
        if (nodeIds.has(`project:${project.id}`) || nodes.length >= nodeLimit - 1) {
          return;
        }
        addNode({
          id: `project:${project.id}`,
          kind: "project",
          label: project.name,
          projectId: project.id,
          metadata: { rootPath: project.rootPath, status: project.status },
        });
      };
      const addSessionNode = (session: GraphSession, withContainsEdge: boolean): boolean => {
        const sessionNodeId = `session:${session.id}`;
        if (withContainsEdge && !edgeRoom()) {
          return false;
        }
        if (
          !addNode({
            id: sessionNodeId,
            kind: "session",
            label: session.title,
            projectId: session.projectId,
            sessionId: session.id,
            metadata: {
              completedAt: session.completedAt,
              changedFilesCount: session.changedFiles.length,
              verification: session.verificationStatus,
            },
          })
        ) {
          return false;
        }
        const projectNodeId = `project:${session.projectId}`;
        if (withContainsEdge) {
          addEdge({
            id: `contains:${session.projectId}:${session.id}`,
            from: projectNodeId,
            to: sessionNodeId,
            kind: "contains",
          });
        }
        if (!sourceSessionIdSet.has(session.id)) {
          sourceSessionIdSet.add(session.id);
          sourceSessionIds.push(session.id);
        }
        return true;
      };
      const addFileRelation = (session: GraphSession, file: string): boolean => {
        const fileNodeId = `file:${session.projectId}:${file}`;
        if (
          !edgeRoom() ||
          !addNode({
            id: fileNodeId,
            kind: "file",
            label: file,
            projectId: session.projectId,
            metadata: { path: file },
          })
        ) {
          return false;
        }
        addEdge({
          id: `changed-file:${session.id}:${file}`,
          from: `session:${session.id}`,
          to: fileNodeId,
          kind: "changed_file",
        });
        return true;
      };
      const addKnowledgeRelation = (item: KnowledgeRecord, parentId: string): boolean => {
        const knowledgeNodeId = `knowledge:${item.id}`;
        if (
          !edgeRoom() ||
          !addNode({
            id: knowledgeNodeId,
            kind: "knowledge",
            label: item.title,
            projectId: item.projectId,
            sessionId: item.sessionId,
            metadata: { kind: item.kind, status: item.status, tagsCount: item.tags.length },
          })
        ) {
          return false;
        }
        addEdge({
          id: `has-knowledge:${parentId}:${item.id}`,
          from: parentId,
          to: knowledgeNodeId,
          kind: "has_knowledge",
        });
        return true;
      };
      const addEvidenceRelation = (item: GraphEvidenceRow): boolean => {
        const evidenceNodeId = `evidence:${item.id}`;
        if (
          !edgeRoom() ||
          !addNode({
            id: evidenceNodeId,
            kind: "evidence",
            label: `${item.kind}: ${truncateText(item.summary ?? item.reference, 120)}`,
            projectId: item.project_id,
            sessionId: item.session_id,
            metadata: {
              kind: item.kind,
              reference: item.reference,
              capturedAt: item.captured_at,
            },
          })
        ) {
          return false;
        }
        addEdge({
          id: `has-evidence:${item.session_id}:${item.id}`,
          from: `session:${item.session_id}`,
          to: evidenceNodeId,
          kind: "has_evidence",
        });
        return true;
      };

      if (phase === "projects") {
        while (projectOffset < projects.length) {
          const project = projects[projectOffset]!;
          if (
            !addNode({
              id: `project:${project.id}`,
              kind: "project",
              label: project.name,
              projectId: project.id,
              metadata: { rootPath: project.rootPath, status: project.status },
            })
          ) {
            break;
          }
          projectOffset += 1;
        }
        if (projectOffset >= projects.length) {
          phase = "sessions";
        }
      }

      if (phase === "sessions") {
        let pageSessionCount = 0;
        while (sessionOffset < totalSessions && pageSessionCount < sessionLimit) {
          const session = sessionWindow[sessionOffset - windowStart]!;
          const project = projects.find((candidate) => candidate.id === session.projectId);
          if (project) {
            addProjectContext(project);
          }
          if (!addSessionNode(session, relationOffset === 0)) {
            break;
          }

          const sessionKnowledge = knowledgeBySession.get(session.id) ?? [];
          const sessionEvidence = evidenceBySession.get(session.id) ?? [];
          const relationCount = session.changedFiles.length + sessionKnowledge.length + sessionEvidence.length;
          const relationStart = Math.min(relationOffset, relationCount);
          let relationIndex = relationStart;
          for (; relationIndex < relationCount; relationIndex += 1) {
            const fileCount = session.changedFiles.length;
            const knowledgeCountForSession = sessionKnowledge.length;
            const relationAdded =
              relationIndex < fileCount
                ? addFileRelation(session, session.changedFiles[relationIndex]!)
                : relationIndex < fileCount + knowledgeCountForSession
                  ? addKnowledgeRelation(sessionKnowledge[relationIndex - fileCount]!, `session:${session.id}`)
                  : addEvidenceRelation(sessionEvidence[relationIndex - fileCount - knowledgeCountForSession]!);
            if (!relationAdded) {
              break;
            }
          }
          if (relationIndex < relationCount) {
            relationOffset = relationIndex;
            break;
          }
          relationOffset = 0;
          sessionOffset += 1;
          pageSessionCount += 1;
        }

        if (sessionOffset >= totalSessions && relationOffset === 0) {
          phase = "project_knowledge";
          relationOffset = Math.min(
            decodedCursor?.phase === "project_knowledge" ? decodedCursor.relationOffset : 0,
            projectKnowledge.length,
          );
        }
      }

      if (phase === "project_knowledge") {
        while (relationOffset < projectKnowledge.length) {
          const item = projectKnowledge[relationOffset]!;
          const project = projects.find((candidate) => candidate.id === item.projectId);
          if (project) {
            addProjectContext(project);
          }
          if (!addKnowledgeRelation(item, `project:${item.projectId}`)) {
            break;
          }
          relationOffset += 1;
        }
      }

      // A link whose Sessions land on different pages is sent with either page; the client joins pages by node id.
      // Link edges are not part of the edge limit, so a full page still carries the links of its Sessions. They are bounded by
      // the links already read for the scope.
      addSessionLinkEdges(sessionLinks, (edge) => {
        if (edgeIds.has(edge.id) || (!nodeIds.has(edge.from) && !nodeIds.has(edge.to))) {
          return;
        }
        edgeIds.add(edge.id);
        edges.push(edge);
      });
      const hasNext =
        phase === "projects"
          ? projectOffset < projects.length
          : phase === "sessions"
            ? sessionOffset < totalSessions || relationOffset > 0 || projectKnowledge.length > 0
            : relationOffset < projectKnowledge.length;
      const nextCursor = hasNext
        ? resumeGraphCursor({ phase, projectOffset, sessionOffset, relationOffset }, decodedCursor, cursorScope)
        : undefined;
      nodesTruncated = nodesTruncated || hasNext || nodes.length < totalNodes;
      edgesTruncated = edgesTruncated || hasNext || edges.length < totalEdges;
      const pageInfo = {
        unit: "sessions" as const,
        phase,
        offset: pageStartSessionOffset,
        pageSize: sessionLimit,
        hasNext,
      };

      return {
        outcome: "graph",
        project: scopedProject,
        projects,
        nodes,
        edges,
        totalNodes,
        totalEdges,
        totalNodesByKind,
        sourceProjectIds: projects.map((project) => project.id),
        sourceSessionIds,
        truncation: {
          nodeLimit,
          edgeLimit,
          nodesTruncated,
          edgesTruncated,
        },
        pageInfo,
        ...(options.cursor && decodedCursor ? { cursor: options.cursor } : {}),
        ...(nextCursor ? { nextCursor } : {}),
      };
    }

    const nodes: GraphNode[] = [];
    const edges: RecordedEdge[] = [];
    const nodeIds = new Set<string>();
    const edgeIds = new Set<string>();
    const sourceSessionIds: string[] = [];
    const sourceSessionIdSet = new Set<string>();
    let nodesTruncated = false;
    let edgesTruncated = false;
    const addNode = (node: GraphNode): void => {
      if (!nodeIds.has(node.id)) {
        if (nodes.length >= nodeLimit) {
          nodesTruncated = true;
          return;
        }
        nodeIds.add(node.id);
        nodes.push(node);
      }
    };
    const addEdge = (edge: RecordedEdge): void => {
      if (edgeIds.has(edge.id) || !nodeIds.has(edge.from) || !nodeIds.has(edge.to)) {
        return;
      }
      if (edges.length >= edgeLimit) {
        edgesTruncated = true;
        return;
      }
      edgeIds.add(edge.id);
      edges.push(edge);
    };

    for (const project of projects) {
      const projectNodeId = `project:${project.id}`;
      addNode({
        id: projectNodeId,
        kind: "project",
        label: project.name,
        projectId: project.id,
        metadata: { rootPath: project.rootPath, status: project.status },
      });
      if (!nodeIds.has(projectNodeId)) {
        continue;
      }

      const sessions = cursorRequested
        ? (sessionsByProject.get(project.id) ?? [])
        : (sessionsByProject.get(project.id) ?? []).slice(0, sessionLimit);
      for (const session of sessions) {
        const sessionNodeId = `session:${session.id}`;
        addNode({
          id: sessionNodeId,
          kind: "session",
          label: session.title,
          projectId: project.id,
          sessionId: session.id,
          metadata: {
            completedAt: session.completedAt,
            changedFilesCount: session.changedFiles.length,
            verification: session.verificationStatus,
          },
        });
        if (!nodeIds.has(sessionNodeId)) {
          break;
        }
        addEdge({
          id: `contains:${project.id}:${session.id}`,
          from: projectNodeId,
          to: sessionNodeId,
          kind: "contains",
        });
        if (!sourceSessionIdSet.has(session.id)) {
          sourceSessionIdSet.add(session.id);
          sourceSessionIds.push(session.id);
        }

        for (const file of session.changedFiles) {
          const fileNodeId = `file:${project.id}:${file}`;
          addNode({
            id: fileNodeId,
            kind: "file",
            label: file,
            projectId: project.id,
            metadata: { path: file },
          });
          addEdge({
            id: `changed-file:${session.id}:${file}`,
            from: sessionNodeId,
            to: fileNodeId,
            kind: "changed_file",
          });
          if (nodesTruncated) {
            break;
          }
        }
        if (nodesTruncated) {
          break;
        }
      }

      if (nodesTruncated) {
        break;
      }

      const knowledgeItems = (knowledgeByProject.get(project.id) ?? []).slice(0, Math.min(200, nodeLimit));
      for (const item of knowledgeItems) {
        const knowledgeNodeId = `knowledge:${item.id}`;
        addNode({
          id: knowledgeNodeId,
          kind: "knowledge",
          label: item.title,
          projectId: project.id,
          sessionId: item.sessionId,
          metadata: { kind: item.kind, status: item.status, tagsCount: item.tags.length },
        });
        if (!nodeIds.has(knowledgeNodeId)) {
          break;
        }
        const parentId =
          item.sessionId && nodeIds.has(`session:${item.sessionId}`) ? `session:${item.sessionId}` : projectNodeId;
        addEdge({
          id: `has-knowledge:${parentId}:${item.id}`,
          from: parentId,
          to: knowledgeNodeId,
          kind: "has_knowledge",
        });
      }

      if (nodesTruncated) {
        break;
      }

      const sessionIds = sessions.map((session) => session.id);
      if (sessionIds.length > 0) {
        const selectedEvidenceRows = sessionIds
          .flatMap((sessionId) => evidenceBySession.get(sessionId) ?? [])
          .sort((left, right) => left.captured_at.localeCompare(right.captured_at) || left.id.localeCompare(right.id));
        for (const item of selectedEvidenceRows) {
          const evidenceNodeId = `evidence:${item.id}`;
          addNode({
            id: evidenceNodeId,
            kind: "evidence",
            label: `${item.kind}: ${truncateText(item.summary ?? item.reference, 120)}`,
            projectId: item.project_id,
            sessionId: item.session_id,
            metadata: {
              kind: item.kind,
              reference: item.reference,
              capturedAt: item.captured_at,
            },
          });
          if (!nodeIds.has(evidenceNodeId)) {
            break;
          }
          addEdge({
            id: `has-evidence:${item.session_id}:${item.id}`,
            from: `session:${item.session_id}`,
            to: evidenceNodeId,
            kind: "has_evidence",
          });
        }
      }

      if (nodesTruncated) {
        break;
      }
    }

    addSessionLinkEdges(sessionLinks, addEdge);
    nodesTruncated = nodesTruncated || nodes.length < totalNodes;
    edgesTruncated = edgesTruncated || edges.length < totalEdges;

    return {
      outcome: "graph",
      project: scopedProject,
      projects,
      nodes,
      edges,
      totalNodes,
      totalEdges,
      totalNodesByKind,
      sourceProjectIds: projects.map((project) => project.id),
      sourceSessionIds,
      truncation: {
        nodeLimit,
        edgeLimit,
        nodesTruncated,
        edgesTruncated,
      },
    };
  }

  private derivedEdges(nodes: readonly GraphNode[], minSessions: number): GraphEdge[] {
    const fileNodeIds = new Set(nodes.filter((node) => node.kind === "file").map((node) => node.id));
    const projectIds = [
      ...new Set(nodes.filter((node) => node.kind === "file" && node.projectId).map((node) => node.projectId!)),
    ];
    if (fileNodeIds.size < 2 || projectIds.length === 0) {
      return [];
    }
    const sessions = (
      this.db
        .prepare(
          `SELECT project_id, changed_files_json FROM sessions
           WHERE voided_at IS NULL AND project_id IN (SELECT value FROM json_each(?))`,
        )
        .all(JSON.stringify(projectIds)) as Array<{ project_id: string; changed_files_json: string }>
    ).map((row) => ({ projectId: row.project_id, changedFiles: parseChangedFiles(row.changed_files_json) }));
    return coChangedEdges(sessions, fileNodeIds, Math.max(2, minSessions));
  }
}
