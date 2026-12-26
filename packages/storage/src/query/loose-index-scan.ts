import type { DatabaseSync } from "node:sqlite";
import { throughIndex, type NamedReadIndex } from "../database-schema.js";

/**
 * Where the distinct Agent clients of a filter's option list are read: a table with an index led by
 * `(agent_client, project_id)`, and the condition one of its rows must meet besides a tracked project.
 */
interface AgentClientSource {
  /** The table's index led by `(agent_client, project_id)`. */
  index: NamedReadIndex;
  /** Extra condition on a qualifying row, answered by the index's next column (one seek). */
  live: string;
  /** A row without a project counts (an Agent read outside any project). */
  projectlessCounts: boolean;
}

const SOURCES = {
  sessions: {
    index: "idx_sessions_agent_client_project",
    live: "AND (voided_at IS NULL) = 1",
    projectlessCounts: false,
  },
  agentReads: {
    index: "idx_agent_read_audit_client_project",
    live: "",
    projectlessCounts: true,
  },
} as const satisfies Record<string, AgentClientSource>;

/**
 * The distinct Agent clients that have a qualifying row, in order, by a loose index scan: each next client is one seek
 * past the last on `(agent_client, project_id, ...)`, and a client qualifies through one seek per project it has rows in
 * until the first tracked one (plus one seek for a row without a project, where those count), and a project is checked
 * by one primary-key seek the first time it is met. Cost O((clients + client-project pairs) · log n) seeks, never the
 * rows of the table and never the list of projects.
 */
export function distinctAgentClients(db: DatabaseSync, source: keyof typeof SOURCES): string[] {
  const { index, live, projectlessCounts } = SOURCES[source] as AgentClientSource;
  const table = throughIndex(index, "t");
  // One primary-key seek per project a client has rows in, remembered: the project count never enters the cost.
  const trackedSeek = db.prepare("SELECT 1 AS found FROM projects WHERE id = ? AND status = 'tracked'");
  const trackedById = new Map<string, boolean>();
  const isTracked = (projectId: string): boolean => {
    let tracked = trackedById.get(projectId);
    if (tracked === undefined) trackedById.set(projectId, (tracked = trackedSeek.get(projectId) !== undefined));
    return tracked;
  };
  const firstClient = db.prepare(`SELECT MIN(agent_client) AS value FROM ${table} WHERE agent_client IS NOT NULL`);
  const nextClient = db.prepare(`SELECT MIN(agent_client) AS value FROM ${table} WHERE agent_client > ?`);
  const firstProject = db.prepare(
    `SELECT MIN(project_id) AS value FROM ${table} WHERE agent_client = ? AND project_id IS NOT NULL`,
  );
  const nextProject = db.prepare(
    `SELECT MIN(project_id) AS value FROM ${table} WHERE agent_client = ? AND project_id > ?`,
  );
  const liveIn = db.prepare(
    `SELECT 1 AS found FROM ${table} WHERE agent_client = ? AND project_id = ? ${live} LIMIT 1`,
  );
  const projectless = db.prepare(
    `SELECT 1 AS found FROM ${table} WHERE agent_client = ? AND project_id IS NULL ${live} LIMIT 1`,
  );
  const qualifies = (client: string): boolean => {
    if (projectlessCounts && projectless.get(client)) return true;
    for (let project = firstProject.get(client) as { value: string | null }; project.value !== null;) {
      if (isTracked(project.value) && liveIn.get(client, project.value)) return true;
      project = nextProject.get(client, project.value) as { value: string | null };
    }
    return false;
  };
  const clients: string[] = [];
  for (let next = firstClient.get() as { value: string | null }; next.value !== null;) {
    if (qualifies(next.value)) clients.push(next.value);
    next = nextClient.get(next.value) as { value: string | null };
  }
  return clients;
}
