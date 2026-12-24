/*
 * The truth a path search is judged against: a breadth-first search with no budget over the same rows, written without
 * the product's path search or graph code. Relations: a project contains its live Sessions; a Session changed its
 * files, holds its active Knowledge and its live Evidence, and is linked to Sessions; active Knowledge that no live
 * Session holds hangs on its project. With `includeDerived`, two files of one project that three or more Sessions of
 * at most 20 files changed together are related too.
 */

/** A Session listing more files than this says nothing about co-change. */
const CO_CHANGE_FILE_LIMIT = 20;
const CO_CHANGE_SESSIONS = 3;

/**
 * @typedef {{ projects: Array<{ id: string, name: string }>,
 *   sessions: Array<{ id: string, projectId: string, completedAt: string, changedFiles: string[] }>,
 *   knowledge: Array<{ id: string, projectId: string, sessionId: string | null }>,
 *   evidence: Array<{ id: string, sessionId: string }>,
 *   links: Array<{ sessionId: string, relatedSessionId: string }> }} PathRows
 * @typedef {ReturnType<typeof buildPathModel>} PathModel
 */

/** @param {PathRows} rows */
export function buildPathModel(rows) {
  /** @type {Map<string, number>} */
  const index = new Map();
  /** @type {string[]} */
  const names = [];
  /** @type {number[][]} */
  const adjacency = [];
  /** @type {string[]} */
  const projectOf = [];
  const node = (name, projectId) => {
    let found = index.get(name);
    if (found === undefined) {
      found = names.length;
      index.set(name, found);
      names.push(name);
      adjacency.push([]);
      projectOf.push(projectId);
    }
    return found;
  };
  const relate = (a, b) => {
    adjacency[a].push(b);
    adjacency[b].push(a);
  };
  const projects = [...rows.projects].sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true }));
  for (const project of projects) node(`project:${project.id}`, project.id);
  const tracked = new Set(projects.map((project) => project.id));
  /** @type {Map<string, { id: string, projectId: string, completedAt: string, files: string[], node: number }>} */
  const sessions = new Map();
  for (const session of rows.sessions) {
    if (!tracked.has(session.projectId)) continue;
    const at = node(`session:${session.id}`, session.projectId);
    const files = [...new Set(session.changedFiles)];
    sessions.set(session.id, {
      id: session.id,
      projectId: session.projectId,
      completedAt: session.completedAt,
      files,
      node: at,
    });
    relate(node(`project:${session.projectId}`, session.projectId), at);
    for (const file of files) relate(at, node(`file:${session.projectId}:${file}`, session.projectId));
  }
  for (const item of rows.knowledge) {
    if (!tracked.has(item.projectId)) continue;
    const holder = item.sessionId === null ? undefined : sessions.get(item.sessionId);
    const parent = holder ? holder.node : node(`project:${item.projectId}`, item.projectId);
    relate(parent, node(`knowledge:${item.id}`, item.projectId));
  }
  for (const item of rows.evidence) {
    const holder = sessions.get(item.sessionId);
    if (holder) relate(holder.node, node(`evidence:${item.id}`, holder.projectId));
  }
  const links = [];
  for (const link of rows.links) {
    const from = sessions.get(link.sessionId);
    const to = sessions.get(link.relatedSessionId);
    if (!from || !to) continue;
    relate(from.node, to.node);
    links.push([from.id, to.id]);
  }
  return { projects, sessions, index, names, adjacency, projectOf, links, derived: new Map() };
}

/** Reads the rows the model needs; named columns only. */
export function readPathModel(database) {
  const all = (sql) => database.prepare(sql).all();
  const changedFiles = (json) => {
    try {
      const parsed = JSON.parse(json);
      return Array.isArray(parsed) ? parsed.filter((file) => typeof file === "string") : [];
    } catch {
      return [];
    }
  };
  return buildPathModel({
    projects: all("SELECT id, name FROM projects WHERE status = 'tracked'").map((row) => ({
      id: String(row.id),
      name: String(row.name),
    })),
    sessions: all(
      "SELECT id, project_id, completed_at, changed_files_json FROM sessions WHERE voided_at IS NULL ORDER BY id",
    ).map((row) => ({
      id: String(row.id),
      projectId: String(row.project_id),
      completedAt: String(row.completed_at),
      changedFiles: changedFiles(row.changed_files_json),
    })),
    knowledge: all("SELECT id, project_id, session_id FROM knowledge WHERE status = 'active' ORDER BY id").map(
      (row) => ({
        id: String(row.id),
        projectId: String(row.project_id),
        sessionId: row.session_id === null ? null : String(row.session_id),
      }),
    ),
    evidence: all("SELECT id, session_id FROM evidence WHERE voided_at IS NULL ORDER BY id").map((row) => ({
      id: String(row.id),
      sessionId: String(row.session_id),
    })),
    links: all(
      "SELECT session_id, related_session_id FROM session_links WHERE removed_at IS NULL ORDER BY walk_seq",
    ).map((row) => ({ sessionId: String(row.session_id), relatedSessionId: String(row.related_session_id) })),
  });
}

/** The files that share enough Sessions with the file at `node`, computed when a search first reaches it. */
function derivedNeighbours(model, node) {
  let found = model.derived.get(node);
  if (found) return found;
  found = [];
  if (model.names[node].startsWith("file:")) {
    const counts = new Map();
    const files = model.adjacency[node];
    for (const sessionNode of new Set(files)) {
      const session = model.sessions.get(model.names[sessionNode].slice("session:".length));
      if (!session || session.files.length > CO_CHANGE_FILE_LIMIT) continue;
      for (const file of session.files) {
        const other = model.index.get(`file:${session.projectId}:${file}`);
        if (other !== node) counts.set(other, (counts.get(other) ?? 0) + 1);
      }
    }
    for (const [other, count] of counts) if (count >= CO_CHANGE_SESSIONS) found.push(other);
  }
  model.derived.set(node, found);
  return found;
}

/**
 * The number of relations on a shortest path, or null when there is none (or an end is not a node of the scope).
 *
 * @param {PathModel} model
 * @param {{ projectId?: string, includeDerived?: boolean }} scope
 */
export function truthDistance(model, from, to, scope) {
  const start = model.index.get(from);
  const goal = model.index.get(to);
  const inScope = (node) => scope.projectId === undefined || model.projectOf[node] === scope.projectId;
  if (start === undefined || goal === undefined || !inScope(start) || !inScope(goal)) return null;
  if (start === goal) return 0;
  const depth = new Int32Array(model.names.length).fill(-1);
  depth[start] = 0;
  const queue = [start];
  for (let head = 0; head < queue.length; head += 1) {
    const current = queue[head];
    const lists = scope.includeDerived
      ? [model.adjacency[current], derivedNeighbours(model, current)]
      : [model.adjacency[current]];
    for (const list of lists) {
      for (const next of list) {
        if (depth[next] !== -1 || !inScope(next)) continue;
        depth[next] = depth[current] + 1;
        if (next === goal) return depth[next];
        queue.push(next);
      }
    }
  }
  return null;
}

/** Whether the data relates the two nodes. */
export function related(model, a, b, scope) {
  const from = model.index.get(a);
  const to = model.index.get(b);
  if (from === undefined || to === undefined) return false;
  return (
    model.adjacency[from].includes(to) || (scope.includeDerived === true && derivedNeighbours(model, from).includes(to))
  );
}
