// The answer of `relatedPending` by scoring every pending item, for a differential test. Nothing here comes from the
// product but the shape of the input: tokens, path normalization, patterns, weights and order are written out again.
import type { DatabaseSync } from "node:sqlite";
import { fileKeyTruth } from "./file-key-truth.js";

/** What a caller passes, already cut into terms and normalized paths by the test itself. */
export interface TruthFocus {
  projectId?: string;
  terms: string[];
  paths: string[];
  sources: string[];
  excludeSession?: string;
  excludeItems?: string[];
  identifierText?: string;
  nextSteps?: string[];
}

interface Row {
  id: string;
  text: string;
  position: number;
  session: string;
  title: string;
  summary: string;
  completed: string;
  files: string;
}

const fold = (text: string) => text.replace(/[A-Z]/g, (letter) => letter.toLowerCase());
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function spans(text: string): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (const m of text.matchAll(/(?<![\w&])#(\d{1,7})\b(?!\.\d)|\/(?:issues|pull)\/(\d{1,7})\b/g))
    out.push([Number(m[1] ?? m[2]), Number(m[1] ?? m[2])]);
  for (const m of text.matchAll(/(?<![\w&])#(\d{1,7})\s*[-–—~～]\s*#(\d{1,7})\b(?!\.\d)/g))
    if (Number(m[1]) < Number(m[2]) && Number(m[2]) - Number(m[1]) <= 50) out.push([Number(m[1]), Number(m[2])]);
  return out;
}
const versions = (text: string) =>
  [...text.matchAll(/(?<![\w.])v?(\d{1,3}\.\d{1,3}\.\d{1,3})(?!\w|\.\d)/g)].map((m) => m[1]!);
const overlap = (a: Array<[number, number]>, b: Array<[number, number]>) =>
  a.some(([x, y]) => b.some(([u, v]) => x <= v && u <= y));

function files(json: string, project: { name: string; root: string }): string[] {
  try {
    const list: unknown = JSON.parse(json);
    return Array.isArray(list)
      ? list.filter((p): p is string => typeof p === "string").map((path) => fileKeyTruth(path, project))
      : [];
  } catch {
    return [];
  }
}

/** Whether a list says less than every file: it is no list, or an entry of it is no text. */
function unread(json: string): boolean {
  try {
    const list: unknown = JSON.parse(json);
    return !Array.isArray(list) || list.some((path) => typeof path !== "string");
  } catch {
    return true;
  }
}

export function relatedPendingTruth(db: DatabaseSync, focus: TruthFocus) {
  const rows = (
    db
      .prepare(
        `SELECT i.id, i.text, i.position, s.id AS session, s.title, s.summary, s.completed_at AS completed,
           s.changed_files_json AS files, p.id AS project, p.name, p.root_path AS root
         FROM outstanding_items i NOT INDEXED JOIN sessions s ON s.id = i.source_session_id AND s.project_id = i.project_id
         JOIN projects p ON p.id = i.project_id
         WHERE i.status = 'pending' AND s.voided_at IS NULL AND p.status = 'tracked'`,
      )
      .all() as unknown as Array<Row & { project: string; name: string; root: string }>
  )
    .filter((r) => focus.projectId === undefined || r.project === focus.projectId)
    .filter((r) => r.session !== focus.excludeSession && !focus.excludeItems?.includes(r.id));
  const steps = (focus.nextSteps ?? []).map(spans);
  const mine = spans(focus.identifierText ?? "");
  const mineVersions = new Set(versions(focus.identifierText ?? ""));
  if (![focus.terms, focus.paths, focus.sources, mine, [...mineVersions], steps.flat()].some((list) => list.length))
    return { items: [], total: 0, unread: false };
  const all = rows
    .map((r) => {
      const text = fold(r.text);
      const title = fold(r.title);
      const summary = fold([...r.summary].slice(0, 2000).join(""));
      const paths = files(r.files, r);
      const count = (where: string) => focus.terms.filter((term) => where.includes(term)).length;
      const source = focus.sources.indexOf(r.session);
      const score =
        3 * count(text) +
        0.5 * count(title) +
        0.25 * count(summary) +
        (source < 0 ? 0 : (20 - source) / 20) +
        10 *
          focus.paths.filter((q) =>
            paths.some((p) => p === q || p.startsWith(`${q}/`) || p.endsWith(`/${q}`) || q.endsWith(`/${p}`)),
          ).length;
      const own = spans(r.text);
      return {
        ...r,
        score,
        done: overlap(own, mine) || versions(r.text).some((v) => mineVersions.has(v)),
        step: steps.findIndex((step) => overlap(step, own)),
      };
    })
    .sort(
      (a, b) =>
        cmp(b.completed, a.completed) || cmp(b.session, a.session) || a.position - b.position || cmp(a.id, b.id),
    );
  // A stable sort over the display order.
  const best = [...all].sort((a, b) => b.score - a.score);
  const leading = all.filter((r) => r.step >= 0).slice(0, 3);
  const order = [
    ...leading,
    ...best.filter((r) => r.done && !leading.includes(r)),
    ...best.filter((r) => !r.done && r.score > 0 && !leading.includes(r)),
  ];
  return {
    items: order.slice(0, 5).map((r) => ({
      id: r.id,
      text: r.text,
      done: r.done,
      step: r.step < 0 ? undefined : r.step,
    })),
    total: order.length,
    unread: focus.paths.length > 0 && rows.some((r) => unread(r.files)),
  };
}
