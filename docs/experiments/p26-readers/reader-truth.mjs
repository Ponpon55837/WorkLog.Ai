/*
 * What each reader should answer, by plain loops over the path rows of `path-truth.mjs` and the fact rows. Shares nothing
 * with the readers, the read gate or the projection.
 */
import { Buffer } from "node:buffer";
import { exactOf, keyOf, truth } from "./path-truth.mjs";

const bytes = (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b));
const newest = (a, b) => b.time - a.time || b.seq - a.seq;
export const parent = (key) => {
  const parts = key.split("/");
  parts.pop();
  return key.includes("/") ? parts.join("/") : ".";
};

/** Everything the readers may be asked about, of one moment. */
export function snapshot(db, options) {
  const sessions = db
    .prepare(
      `SELECT id, project_id, completed_at, walk_seq, voided_at, changed_files_json, changed_file_changes_json,
         verification_json, changed_files_confirmed, title, work_summary_json FROM sessions`,
    )
    .all();
  const projects = db.prepare("SELECT id, name, root_path, status FROM projects").all();
  const open = db.prepare("SELECT source_session_id AS id, project_id FROM outstanding_items WHERE status = 'pending'").all();
  const { rows, skips } = truth(sessions, options);
  const byId = new Map(sessions.map((session) => [session.id, session]));
  const live = new Set(sessions.filter((session) => session.voided_at === null).map((session) => session.id));
  return { sessions, projects, open, rows, skips, byId, live };
}

export const incomplete = (world, projectIds) => world.skips.some((skip) => projectIds.includes(skip.project_id));

/** The spelling an input means: the first form that some Session of the project recorded. */
function meant(world, project, raw, mode) {
  const lower = raw.split("\\").join("/").toLowerCase();
  const root = `${project.root_path.toLowerCase()}/`;
  const plain = lower.startsWith(root) ? raw.slice(root.length) : raw;
  if (mode === "exact") return exactOf(plain);
  let line = plain.split("\\").join("/");
  const anchor = /#l[0-9]/i.exec(line);
  if (anchor) line = line.slice(0, anchor.index);
  for (let i = 0; i < 1; i += 1) line = line.replace(/(:[0-9]+){1,2}$/, "");
  const name = `${project.name.toLowerCase()}/`;
  const forms = [plain, line, line.toLowerCase().startsWith(name) ? line.slice(name.length) : line]
    .map(exactOf)
    .filter((each) => each !== undefined)
    .map(keyOf);
  return forms.find((key) => world.rows.some((row) => row.project_id === project.id && row.path_key === key)) ?? forms[0];
}

function hint(session, wanted, mode) {
  const same = mode === "exact" ? (path) => path : keyOf;
  let list;
  try {
    list = JSON.parse(session.changed_file_changes_json);
  } catch {
    return undefined;
  }
  if (!Array.isArray(list)) return undefined;
  const edges = [];
  for (const item of list) {
    if (item?.status !== "renamed" || typeof item.path !== "string" || typeof item.previousPath !== "string") continue;
    const [from, to] = [exactOf(item.previousPath), exactOf(item.path)];
    if (from !== undefined && to !== undefined && same(from) !== same(to)) edges.push([same(from), same(to), from]);
  }
  const into = edges.filter(([, to]) => to === wanted);
  if (into.length === 0) return undefined;
  const previousPaths = [...new Set(into.map(([, , from]) => from))].sort(bytes);
  const chained = into.some(([from, to]) => edges.some((edge) => edge[1] === from || edge[0] === to));
  return { previousPaths, uncertain: previousPaths.length > 1 || chained };
}

/** `fixed` is the path a list was opened on: later rows may give its input another meaning. */
export function historyOf(world, project, raw, mode, fixed) {
  const wanted = fixed ?? meant(world, project, raw, mode);
  const field = mode === "exact" ? "path_exact" : "path_key";
  const rows = world.rows.filter((row) => row.project_id === project.id && row[field] === wanted);
  const members = [...new Set(rows.map((row) => row.session_id))].map((id) => {
    const session = world.byId.get(id);
    const own = rows.find((row) => row.session_id === id);
    let decisions = 0;
    try {
      decisions = JSON.parse(session.work_summary_json).decisions?.length ?? 0;
    } catch {
      // Unreadable: none.
    }
    const found = hint(session, wanted, mode);
    return {
      time: own.completed_at,
      seq: session.walk_seq,
      broad: own.file_count > 20,
      decided: decisions > 0,
      item: {
        id,
        completedAt: session.completed_at,
        title: session.title,
        status: own.verification_status,
        pending: world.open.filter((item) => item.id === id && item.project_id === project.id).length,
        ...(found ? { hint: found } : {}),
      },
    };
  });
  members.sort(newest);
  const items = members.map((member) => member.item);
  const verification = {};
  for (const { status } of items) verification[status] = (verification[status] ?? 0) + 1;
  const spelled = new Map();
  for (const row of mode === "exact" ? [] : rows) spelled.set(row.path_exact, (spelled.get(row.path_exact) ?? 0) + 1);
  return {
    wanted,
    items,
    totals: {
      sessions: items.length,
      ...(items.length ? { firstAt: items.at(-1).completedAt, lastAt: items[0].completedAt } : {}),
      verification,
      withDecisions: members.filter((member) => member.decided).length,
      pendingItems: items.reduce((sum, item) => sum + item.pending, 0),
      broadChanges: members.filter((member) => member.broad).length,
    },
    spellings: [...spelled].map(([path, sessions]) => ({ path, sessions })).sort((a, b) => b.sessions - a.sessions || bytes(a.path, b.path)),
  };
}

/** The first page of a history as the reader gives it, at one page size. */
export function firstPage(history, limit) {
  const late = history.items.slice(limit).filter((item) => ["failed", "not_run"].includes(item.status));
  return {
    totals: history.totals,
    items: history.items.slice(0, limit),
    attention: late.slice(0, 3),
    omitted: { older: Math.max(0, history.items.length - limit), attention: Math.max(0, late.length - 3) },
    ...(history.spellings.length > 1 ? { spellings: history.spellings.slice(0, 5) } : {}),
    ...(history.spellings.length > 5 ? { moreSpellings: true } : {}),
  };
}

const counted = (row) => row.role === "changed" && row.file_count <= 20;
const inside = (row, range) => (range?.from === undefined || row.completed_at >= range.from) && (range?.before === undefined || row.completed_at < range.before);

/** The Sessions of one file or directory, newest first. */
export function membersOf(world, { projectId, groupBy, key, range }) {
  const at = groupBy === "directory" ? parent : (path) => path;
  const ids = new Set(
    world.rows.filter((row) => row.project_id === projectId && counted(row) && inside(row, range) && at(row.path_key) === key).map((row) => row.session_id),
  );
  return [...ids]
    .map((id) => {
      const session = world.byId.get(id);
      const row = world.rows.find((each) => each.session_id === id);
      return { time: row.completed_at, seq: session.walk_seq, item: { id, title: session.title, completedAt: session.completed_at, status: row.verification_status } };
    })
    .sort(newest)
    .map((member) => member.item);
}

export function hotspotsOf(world, { projectId, range, groupBy = "file", limit }) {
  const tracked = world.projects.filter((project) => project.status === "tracked" && (projectId === undefined || project.id === projectId));
  const at = groupBy === "directory" ? parent : (path) => path;
  const groups = [];
  for (const { id } of tracked) {
    const rows = world.rows.filter((row) => row.project_id === id && counted(row) && inside(row, range));
    for (const key of new Set(rows.map((row) => at(row.path_key)))) {
      const sessions = membersOf(world, { projectId: id, groupBy, key, range });
      groups.push({
        projectId: id,
        key,
        sessionCount: sessions.length,
        failedCount: sessions.filter((session) => session.status === "failed").length,
        notRunCount: sessions.filter((session) => session.status === "not_run").length,
        lastChangedAt: sessions[0].completedAt,
        recentSessions: sessions.slice(0, 5),
      });
    }
  }
  return groups
    .sort((a, b) =>
      b.sessionCount - a.sessionCount || b.failedCount - a.failedCount || bytes(b.lastChangedAt, a.lastChangedAt) ||
      bytes(a.key, b.key) || bytes(a.projectId, b.projectId))
    .slice(0, limit);
}

export function hintsFor(world, project, paths, since) {
  const found = new Map();
  for (const raw of paths) {
    const key = meant(world, project, raw, "key");
    if (key === undefined || found.has(key)) continue;
    const ids = (keep) => new Set(world.rows.filter((row) => row.project_id === project.id && row.path_key === key && row.role === "changed" && keep(row)).map((row) => row.session_id));
    const recent = ids((row) => row.file_count <= 20 && row.completed_at >= since);
    const status = (name) => [...recent].filter((id) => world.rows.find((row) => row.session_id === id).verification_status === name).length;
    const total = ids(() => true).size;
    if (total > 0) found.set(key, { path: raw, sessionCount: recent.size, failedCount: status("failed"), notRunCount: status("not_run"), totalSessions: total });
  }
  return [...found.values()];
}
