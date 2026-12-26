// Related work as every Session of the project gives it (#659): read them all, compare the files, sort. Its own reading
// of a path, sharing nothing with the service or `normalizePath`.
import type { DatabaseSync } from "node:sqlite";

type Row = {
  id: string;
  project_id: string;
  completed_at: string;
  changed_files_json: string;
  changed_files_confirmed: number;
  voided_at: string | null;
};

const bytes = (a: string, b: string): number => Buffer.compare(Buffer.from(a), Buffer.from(b));

function listed(json: string): string[] {
  try {
    const list: unknown = JSON.parse(json);
    return Array.isArray(list) ? list.filter((path) => typeof path === "string") : [];
  } catch {
    return [];
  }
}

/**
 * One file of a project however it is spelled: no root or project name, line, case or closing slash; "" for none, which
 * `.` and `..` are too.
 */
export function fileOf(path: string, name: string, root: string): string {
  let file = path.trim().split("\\").join("/");
  if (file.startsWith("./")) file = file.slice(2);
  file = file
    .replace(/#L\d+.*$/i, "")
    .replace(/:\d+(:\d+)?$/, "")
    .toLowerCase();
  const below = [root.split("\\").join("/").replace(/\/+$/, ""), name].map((prefix) => prefix.toLowerCase());
  if (file === below[0]) return "";
  const prefix = below.find((start) => start !== "" && file.startsWith(`${start}/`));
  file = (prefix === undefined ? file : file.slice(prefix.length + 1)).replace(/\/+$/, "");
  const folder = file.split("/").every((segment) => segment === "." || segment === "..");
  return folder || /^(\/|[a-z]:\/)/.test(file) ? "" : file;
}

/**
 * The ids and shared files of the answer, in order, or undefined when the Session has nothing to compare by. With
 * `only`, what the one other Session shares.
 */
export function relatedWorkTruth(
  db: DatabaseSync,
  id: string,
  only?: string,
): Array<{ id: string; shared: string[] }> | undefined {
  const all = db
    .prepare(
      `SELECT id, project_id, completed_at, changed_files_json, changed_files_confirmed, voided_at FROM sessions`,
    )
    .all() as Row[];
  const focus = all.find((row) => row.id === id)!;
  const project = db.prepare("SELECT name, root_path, status FROM projects WHERE id = ?").get(focus.project_id) as {
    name: string;
    root_path: string;
    status: string;
  };
  const filesOf = (row: Row): Set<string> => {
    const list = listed(row.changed_files_json);
    if (row.voided_at !== null || row.changed_files_confirmed !== 1 || list.length > 20) return new Set();
    return new Set(list.map((path) => fileOf(path, project.name, project.root_path)).filter(Boolean));
  };
  const wanted = filesOf(focus);
  if (project.status !== "tracked" || wanted.size === 0) return undefined;
  const links = db.prepare(
    "SELECT session_id AS a, related_session_id AS b FROM session_links WHERE removed_at IS NULL",
  );
  const linked = new Set(
    (links.all() as Array<{ a: string; b: string }>).filter((l) => l.a === id || l.b === id).flatMap((l) => [l.a, l.b]),
  );
  return all
    .filter(
      (row) =>
        row.project_id === focus.project_id && row.id !== id && !linked.has(row.id) && (only ?? row.id) === row.id,
    )
    .map((row) => ({ row, files: filesOf(row) }))
    .map(({ row, files }) => ({ row, size: files.size, shared: [...wanted].filter((file) => files.has(file)).sort() }))
    .filter(({ shared }) => shared.length > 0)
    .sort(
      (a, b) =>
        b.shared.length - a.shared.length ||
        a.size - b.size ||
        bytes(b.row.completed_at, a.row.completed_at) ||
        bytes(a.row.id, b.row.id),
    )
    .slice(0, 5)
    .map(({ row, shared }) => ({ id: row.id, shared }));
}
