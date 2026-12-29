// Two computers that hold one project and used one idempotency key each on their own (#659).
import { mkdirSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import type { ProjectDataExport, ProjectDataImportStrategy, ProjectDataTable } from "../../packages/core/src/index.js";
import { at, fixture, type Fixture } from "./repro-fixture.js";

export const KEY = "issue-42";

/** Every table that holds rows of a Session `record` makes, with the column that names the Session. */
const PARTS = {
  sessions: "id",
  session_decisions: "session_id",
  evidence: "session_id",
  session_links: "session_id",
  outstanding_items: "source_session_id",
  knowledge: "session_id",
  session_diagrams: "session_id",
  work_events: "session_id",
  raw_snapshots: "session_id",
} as const satisfies Partial<Record<ProjectDataTable, string>>;

export const NO_PARTS = Object.fromEntries(Object.keys(PARTS).map((table) => [table, 0]));

const ARCHITECTURE = JSON.stringify({ version: 1, nodes: [{ id: "hive", label: "Hive" }], edges: [] });

export interface Computer {
  f: Fixture;
  id: string;
  root: string;
  /** A Session of the project that every computer holding it has. */
  shared: string;
}

export function firstComputer(): Computer {
  const f = fixture({ onDisk: true });
  const project = f.project("apiary");
  return { f, ...project, shared: f.finalize(project, "shared", { completedAt: at(0), files: ["src/shared.ts"] }) };
}

/** Another computer, which took the project from an export of `from`. */
export function nextComputer(from: Computer): Computer {
  const f = fixture({ onDisk: true });
  const root = `${f.project("other").root}-apiary`;
  mkdirSync(root);
  f.store.importProjectData({ bundle: exportOf(from), remap: [{ from: from.root, to: root }] });
  f.store.updateProject(from.id, { status: "tracked" });
  return { f, id: from.id, root, shared: from.shared };
}

export function finalizeUnderKey(on: Computer, text: string, status: "passed" | "in_progress" = "passed") {
  return on.f.store.finalizeSession({
    projectRoot: on.root,
    idempotencyKey: KEY,
    title: `Title ${text}`,
    summary: `Summary ${text}.`,
    completedAt: at(2),
    workSummary: {
      outcomes: [`Outcome ${text}`],
      scope: ["src"],
      decisions: [{ text: `Decision ${text}`, origin: "agent_autonomous" }],
      verification: [],
      nextSteps: [`Follow up ${text}`],
    },
    changedFiles: ["src/a.ts"],
    verification: { status },
    events: [{ type: "execution", summary: `Event ${text}.` }],
    handoffContent: `Handoff ${text}.`,
    relatedSessionIds: [on.shared],
    diagrams: [{ kind: "architecture", formatVersion: 1, title: `Diagram ${text}`, source: ARCHITECTURE }],
  });
}

export function finalizedId(result: ReturnType<typeof finalizeUnderKey>): string {
  if (result.outcome !== "finalized") throw new Error(result.outcome);
  return result.session.id;
}

/** A finished Session under KEY with a row in every table of PARTS. */
export function record(on: Computer, text: string): string {
  const id = finalizedId(finalizeUnderKey(on, text));
  on.f.store.attachEvidence({ sessionId: id, kind: "test", reference: "suite", summary: `Evidence ${text}` });
  const knowledge = on.f.store.recordKnowledge({
    projectRoot: on.root,
    idempotencyKey: `rule-${id}`,
    kind: "gotcha",
    title: `Rule ${text}`,
    body: `Body ${text}.`,
    sessionId: id,
  });
  if (knowledge.outcome !== "knowledge_recorded") throw new Error(knowledge.outcome);
  return id;
}

export function deleteForGood(on: Computer, id: string): void {
  on.f.store.setSessionVoid({ sessionId: id, voided: true, reason: "Fictional reason." });
  on.f.store.deleteSession(id);
}

export function partsOf(on: Computer, id: string): Record<string, number> {
  return Object.fromEntries(
    Object.entries(PARTS).map(([table, column]) => [
      table,
      Number(on.f.db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${column} = ?`).get(id)!.n),
    ]),
  );
}

/** The summary of each Session of the project but the shared one, by id. */
export function summaries(on: Computer): Record<string, string> {
  const rows = on.f.db
    .prepare("SELECT id, summary FROM sessions WHERE project_id = ? AND id <> ? ORDER BY id")
    .all(on.id, on.shared) as Array<{ id: string; summary: string }>;
  return Object.fromEntries(rows.map(({ id, summary }) => [id, summary]));
}

export function exportOf(on: Computer, whole = false): ProjectDataExport {
  const every = () => (on.f.db.prepare("SELECT id FROM projects").all() as Array<{ id: string }>).map(({ id }) => id);
  return on.f.store.exportProjectData({ projectIds: whole ? every() : [on.id] });
}

export function bringIn(
  into: Computer,
  bundle: ProjectDataExport,
  strategy: ProjectDataImportStrategy = "newer-wins",
  only?: string,
) {
  const request = { bundle, strategy, ...(only ? { projectId: only } : {}) };
  const preview = into.f.store.previewProjectDataImport(request);
  into.f.store.importProjectData(request);
  return preview;
}

/** The tables whose key a file brings, with what a key is unique in beside itself. */
const KEYED = {
  sessions: undefined,
  knowledge: "project_id",
  session_summary_updates: undefined,
  session_work_summary_updates: undefined,
  knowledge_page_versions: "page_id",
  session_diagrams: "session_id",
  agent_review_submissions: "request_id",
  outstanding_cleanup_submissions: "request_id",
} as const satisfies Partial<Record<ProjectDataTable, string | undefined>>;

/**
 * What a row's key becomes when it arrives. The import has no such step today, so the tests change the file instead,
 * which leaves every other rule of the import as the product has it.
 *
 *   yield    key' = key here, if the row is here; the file's key, if no row here holds it; else the row's id
 *   own id   key' = key here, if the row is here; else the row's id
 *   blind id key' = the row's id, also for a row that is here
 */
export type KeyRule = "yield" | "own id" | "blind id";

export function arriving(db: DatabaseSync, bundle: ProjectDataExport, rule: KeyRule): ProjectDataExport {
  const changed = structuredClone(bundle);
  for (const [table, scope] of Object.entries(KEYED) as Array<[keyof typeof KEYED, string | undefined]>) {
    const here = db.prepare(`SELECT idempotency_key AS key FROM ${table} WHERE id = ?`);
    const holder = db.prepare(`SELECT 1 FROM ${table} WHERE idempotency_key = ?${scope ? ` AND ${scope} = ?` : ""}`);
    for (const row of changed.tables[table]) {
      const current = rule === "blind id" ? undefined : (here.get(row.id as string) as { key: string } | undefined);
      const scoped = [row.idempotency_key, ...(scope ? [row[scope]] : [])] as string[];
      const free = rule === "yield" && holder.get(...scoped) === undefined;
      row.idempotency_key = current?.key ?? (free ? row.idempotency_key! : row.id!);
    }
  }
  return changed;
}
