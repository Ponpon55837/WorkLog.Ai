import type { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import type {
  GraphEdge,
  GraphNode,
  GraphResult,
  KnowledgeSourceState,
  SessionVerificationFilter,
  VerificationSummary,
} from "../../packages/core/src/index.js";
import type { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { buildWorld, mulberry32, randomShape } from "../helpers/graph-world.js";

// The keyset graph walk against a reference model of the whole walk, on randomized synthetic worlds (#659 Gate A1/A2).
// The model reads every row of the scope with plain queries and lays the walk out in one list: project nodes (ID order); each live
// Session newest first with its changed files, active Knowledge (newest first), live Evidence (oldest first) and live
// links; then Knowledge without a live Session under its project: voided Session by voided Session the Knowledge
// still active under it, then the Knowledge that cites no Session, newest first. Paging may repeat a node
// on a later page, so the walk is compared in first-seen order:
//   E1 nodes, E2 every edge but links (same order), E3 links (as a set): exactly the model's;
//   E5 every page: a cursor exactly when partial, within its node and edge limits, its edges between its own nodes;
//   totals on the first page only, equal to the model's counts.
// The design's prototype ran this against the reader it replaced on 300 worlds and 1,200 walks; CI runs WORLDS worlds
// (GRAPH_WORLDS=300 locally for the full set).

const WORLDS = Number(process.env.GRAPH_WORLDS ?? 40);

interface Model {
  nodes: string[];
  edges: string[];
  links: string[];
  byKind: Record<string, number>;
}

const nodeText = (node: GraphNode) =>
  JSON.stringify([node.id, node.kind, node.label, node.projectId, node.sessionId ?? null, node.metadata]);
const edgeText = (edge: Pick<GraphEdge, "id" | "from" | "to" | "kind">) =>
  `${edge.id}|${edge.from}|${edge.to}|${edge.kind}`;
const newestFirst = (a: [string, number], b: [string, number]) =>
  a[0] !== b[0] ? (a[0] < b[0] ? 1 : -1) : b[1] - a[1];

/** A pass that lists something not verified is a partial one. */
function verificationOf(json: string | null): SessionVerificationFilter {
  const verification = JSON.parse(json ?? "null") as VerificationSummary | null;
  if (!verification) return "not_supplied";
  return verification.status === "passed" && verification.gaps?.length ? "partial" : verification.status;
}

function parseFiles(json: string | null): string[] {
  try {
    const value = JSON.parse(json ?? "[]") as unknown;
    return Array.isArray(value) ? value.filter((file): file is string => typeof file === "string") : [];
  } catch {
    return [];
  }
}

/** The whole walk of `projects`, read row by row. */
function model(db: DatabaseSync, store: WorkIntelligenceStore, projectId: string | undefined): Model {
  const projects = projectId
    ? [store.getProjectById(projectId)!]
    : store
        .listProjects()
        .filter((project) => project.status === "tracked")
        .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const inScope = new Set(projects.map((project) => project.id));
  const nodes: string[] = [];
  const edges: string[] = [];
  const links = new Set<string>();
  const seenNodes = new Set<string>();
  const seenEdges = new Set<string>();
  const node = (value: GraphNode) => {
    if (seenNodes.has(value.id)) return;
    seenNodes.add(value.id);
    nodes.push(nodeText(value));
  };
  const edge = (value: Pick<GraphEdge, "id" | "from" | "to" | "kind">) => {
    if (seenEdges.has(value.id)) return;
    seenEdges.add(value.id);
    edges.push(edgeText(value));
  };
  for (const project of projects)
    node({
      id: `project:${project.id}`,
      kind: "project",
      label: project.name,
      projectId: project.id,
      metadata: { rootPath: project.rootPath, status: project.status },
    });
  type SessionRow = {
    id: string;
    project_id: string;
    title: string;
    completed_at: string;
    walk_seq: number;
    changed_files_json: string;
    verification_json: string | null;
  };
  const sessions = (db.prepare("SELECT * FROM sessions WHERE voided_at IS NULL").all() as SessionRow[]).filter((row) =>
    inScope.has(row.project_id),
  );
  sessions.sort((a, b) => newestFirst([a.completed_at, a.walk_seq], [b.completed_at, b.walk_seq]));
  const live = new Map(sessions.map((row) => [row.id, row]));
  type KnowledgeRow = {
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
  type SourceRow = { id: string; voided_at: string | null; verification_json: string | null };
  const sources = new Map((db.prepare("SELECT * FROM sessions").all() as SourceRow[]).map((row) => [row.id, row]));
  const knowledge = (db.prepare("SELECT * FROM knowledge WHERE status = 'active'").all() as KnowledgeRow[]).filter(
    (row) => inScope.has(row.project_id),
  );
  knowledge.sort((a, b) => newestFirst([a.updated_at, a.walk_seq], [b.updated_at, b.walk_seq]));
  const sourceStateOf = (id: string | null): KnowledgeSourceState | undefined => {
    const source = sources.get(id ?? "");
    if (!source) return undefined;
    if (source.voided_at !== null) return "voided";
    const recorded = JSON.parse(source.verification_json ?? "{}") as { status?: string };
    return recorded.status === "failed" ? "verification_failed" : undefined;
  };
  const knowledgeNode = (row: KnowledgeRow): GraphNode => ({
    id: `knowledge:${row.id}`,
    kind: "knowledge",
    label: row.title,
    projectId: row.project_id,
    ...(row.session_id ? { sessionId: row.session_id } : {}),
    metadata: {
      kind: row.kind,
      status: row.status,
      tagsCount: (JSON.parse(row.tags_json) as string[]).length,
      ...(sourceStateOf(row.session_id) ? { sourceState: sourceStateOf(row.session_id) } : {}),
    },
  });
  type EvidenceRow = {
    id: string;
    session_id: string;
    project_id: string;
    kind: string;
    reference: string;
    summary: string | null;
    captured_at: string;
    walk_seq: number;
  };
  const evidence = db.prepare("SELECT * FROM evidence WHERE voided_at IS NULL").all() as EvidenceRow[];
  evidence.sort((a, b) =>
    a.captured_at !== b.captured_at ? (a.captured_at < b.captured_at ? -1 : 1) : a.walk_seq - b.walk_seq,
  );
  const linkRows = db
    .prepare("SELECT session_id, related_session_id FROM session_links WHERE removed_at IS NULL")
    .all() as Array<{ session_id: string; related_session_id: string }>;

  for (const session of sessions) {
    const files = parseFiles(session.changed_files_json);
    const sessionId = `session:${session.id}`;
    node({
      id: sessionId,
      kind: "session",
      label: session.title,
      projectId: session.project_id,
      sessionId: session.id,
      metadata: {
        completedAt: session.completed_at,
        changedFilesCount: files.length,
        verification: verificationOf(session.verification_json),
      },
    });
    edge({
      id: `contains:${session.project_id}:${session.id}`,
      from: `project:${session.project_id}`,
      to: sessionId,
      kind: "contains",
    });
    for (const file of files) {
      const fileId = `file:${session.project_id}:${file}`;
      node({ id: fileId, kind: "file", label: file, projectId: session.project_id, metadata: { path: file } });
      edge({ id: `changed-file:${session.id}:${file}`, from: sessionId, to: fileId, kind: "changed_file" });
    }
    for (const row of knowledge.filter((item) => item.session_id === session.id)) {
      node(knowledgeNode(row));
      edge({
        id: `has-knowledge:${sessionId}:${row.id}`,
        from: sessionId,
        to: `knowledge:${row.id}`,
        kind: "has_knowledge",
      });
    }
    for (const row of evidence.filter((item) => item.session_id === session.id)) {
      const label = `${row.kind}: ${row.summary ?? row.reference}`;
      node({
        id: `evidence:${row.id}`,
        kind: "evidence",
        label,
        projectId: row.project_id,
        sessionId: row.session_id,
        metadata: { kind: row.kind, reference: row.reference, capturedAt: row.captured_at },
      });
      edge({
        id: `has-evidence:${row.session_id}:${row.id}`,
        from: sessionId,
        to: `evidence:${row.id}`,
        kind: "has_evidence",
      });
    }
    for (const row of linkRows)
      if (
        (row.session_id === session.id || row.related_session_id === session.id) &&
        live.has(row.session_id) &&
        live.has(row.related_session_id)
      )
        links.add(
          edgeText({
            id: `session_link:${row.session_id}:${row.related_session_id}`,
            from: `session:${row.related_session_id}`,
            to: `session:${row.session_id}`,
            kind: "session_link",
          }),
        );
  }
  // Knowledge without a live Session: voided Session by voided Session (newest stamp first), the Knowledge still active
  // under it, newest first; then the Knowledge that cites none, newest first.
  const voided = (
    db.prepare("SELECT id, walk_seq FROM sessions WHERE voided_at IS NOT NULL").all() as Array<{
      id: string;
      walk_seq: number;
    }>
  ).sort((a, b) => b.walk_seq - a.walk_seq);
  const tail = [
    ...voided.flatMap((session) => knowledge.filter((item) => item.session_id === session.id)),
    ...knowledge.filter((item) => !item.session_id),
  ];
  expect(knowledge.filter((item) => !live.has(item.session_id ?? "")).length, "every row without a live Session").toBe(
    tail.length,
  );
  for (const row of tail) {
    node(knowledgeNode(row));
    edge({
      id: `has-knowledge:project:${row.project_id}:${row.id}`,
      from: `project:${row.project_id}`,
      to: `knowledge:${row.id}`,
      kind: "has_knowledge",
    });
  }
  const byKind: Record<string, number> = { project: 0, session: 0, knowledge: 0, evidence: 0, file: 0 };
  for (const text of nodes) byKind[(JSON.parse(text) as string[])[1]!]! += 1;
  return { nodes, edges, links: [...links].sort(), byKind };
}

function walk(store: WorkIntelligenceStore, options: Record<string, unknown>): GraphResult[] {
  const pages: GraphResult[] = [];
  let cursor: string | undefined;
  for (let guard = 0; guard < 20_000; guard += 1) {
    const page = store.getGraph({ ...options, ...(cursor ? { cursor } : {}) });
    if (page.outcome !== "graph") throw new Error(`Got ${page.outcome}.`);
    pages.push(page);
    if (!page.nextCursor) return pages;
    cursor = page.nextCursor;
  }
  throw new Error("The walk did not end.");
}

function firstSeen<T>(pages: GraphResult[], items: (page: GraphResult) => T[], key: (item: T) => string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const page of pages)
    for (const item of items(page)) {
      const value = key(item);
      if (seen.has(value)) continue;
      seen.add(value);
      out.push(value);
    }
  return out;
}

describe("the graph walk against the reference model", () => {
  it(`lists exactly the model's nodes and edges on ${WORLDS} randomized worlds, four walks each`, () => {
    const failures: string[] = [];
    let walks = 0;
    let pages = 0;
    for (let seed = 1; seed <= WORLDS; seed += 1) {
      const random = mulberry32(seed * 7919);
      const pick = (n: number) => Math.floor(random() * n);
      const shape = randomShape(random);
      const world = buildWorld(seed, shape);
      try {
        for (let run = 0; run < 4; run += 1) {
          const scoped =
            random() < 0.6 ? world.projects[pick(world.projects.length - shape.pausedProjects)]!.id : undefined;
          const options = {
            ...(scoped ? { projectId: scoped } : {}),
            pageSize: [1, 2, 3, 4, 5, 7, 12, 25, 60, 180][pick(10)],
            maxEdges: [1, 2, 3, 5, 9, 20, 60, 360][pick(8)],
            limit: [1, 2, 3, 10, 50][pick(5)],
          };
          const label = `seed ${seed} run ${run} ${JSON.stringify({ ...options, projectId: scoped ? "scoped" : undefined })}`;
          const expected = model(world.db, world.store, scoped);
          const result = walk(world.store, options);
          walks += 1;
          pages += result.length;
          const nodes = firstSeen(result, (page) => page.nodes, nodeText);
          const edges = firstSeen(
            result,
            (page) => page.edges.filter((edge) => edge.kind !== "session_link"),
            edgeText,
          );
          const links = firstSeen(
            result,
            (page) => page.edges.filter((edge) => edge.kind === "session_link"),
            edgeText,
          );
          const problems: string[] = [];
          if (JSON.stringify(nodes) !== JSON.stringify(expected.nodes)) problems.push("E1 nodes");
          if (JSON.stringify(edges) !== JSON.stringify(expected.edges)) problems.push("E2 edges");
          if (JSON.stringify(links.sort()) !== JSON.stringify(expected.links)) problems.push("E3 links");
          for (const [index, page] of result.entries()) {
            const partial = page.completeness.state === "partial";
            if (partial !== (page.nextCursor !== undefined) || page.pageInfo.hasNext !== partial)
              problems.push(`E5 page ${index} cursor`);
            if ((page.truncation.nodesTruncated || page.truncation.edgesTruncated) !== partial)
              problems.push(`E5 page ${index} truncation`);
            if (page.nodes.length > page.truncation.nodeLimit) problems.push(`E5 page ${index} nodes`);
            if (page.edges.filter((edge) => edge.kind !== "session_link").length > page.truncation.edgeLimit)
              problems.push(`E5 page ${index} edges`);
            const ids = new Set(page.nodes.map((node) => node.id));
            if (page.edges.some((edge) => edge.kind !== "session_link" && (!ids.has(edge.from) || !ids.has(edge.to))))
              problems.push(`E5 page ${index} dangling edge`);
            if ((page.totalNodes !== undefined) !== (index === 0)) problems.push(`E5 page ${index} totals`);
          }
          const [first] = result;
          if (first?.totalNodes !== expected.nodes.length) problems.push("totalNodes");
          if (JSON.stringify(first?.totalNodesByKind) !== JSON.stringify(expected.byKind))
            problems.push("totalNodesByKind");
          if (problems.length > 0) failures.push(`${label}: ${problems.join(", ")}`);
        }
      } finally {
        world.close();
      }
    }
    expect(failures).toEqual([]);
    expect(walks).toBe(WORLDS * 4);
    expect(pages).toBeGreaterThan(walks);
  }, 120_000);
});
