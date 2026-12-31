/*
 * The stored JSON cells whose damage still shows a wrong result. A row of `unfixed-cells.json` is a column, a damage, the
 * public entry that is asked, and the result it shows now; the names are those of the damaged-cell matrix.
 */
import {
  carry,
  editSession,
  entryComputer,
  tick,
  workSummary,
  type Answered,
  type EntryComputer,
} from "./entry-computer.js";

export const DAMAGES = ["not JSON", "a text", "the other container", "members of another type"] as const;
export type Damage = (typeof DAMAGES)[number];
export interface UnfixedCell {
  column: string;
  damage: Damage;
  entry: string;
  /** What the entry shows with the cell damaged; it is not what the undamaged cell shows. */
  result: string;
}

export function damagedText(text: string, damage: Damage): string {
  if (damage === "not JSON") return "{damaged";
  if (damage === "a text") return '"damaged"';
  const value = JSON.parse(text) as object;
  if (damage === "the other container") return Array.isArray(value) ? '{"damaged":1}' : '["damaged"]';
  if (Array.isArray(value)) return JSON.stringify([typeof value[0] === "string" ? 7 : "damaged"]);
  return JSON.stringify(Object.fromEntries(Object.keys(value).map((key) => [key, [7]])));
}

const NEWER_COPY = "POST /api/import of a newer copy";

export interface World {
  c: EntryComputer;
  sessionId: string;
  /** The file of another computer, where a person changed the work after it was copied there. */
  newer?: Answered;
}

/** A project with one record of work, one Knowledge and one page. */
export async function unfixedWorld(entry: string): Promise<World> {
  const world = await seededWorld(await entryComputer());
  return entry === NEWER_COPY ? { ...world, newer: await newerCopy(world) } : world;
}

async function seededWorld(c: EntryComputer): Promise<World> {
  const projectRoot = c.root;
  const sessionId = await c.finalize("work", {
    ...workSummary({ outcomes: ["Pruned"], decisions: ["Use blue"], nextSteps: ["Paint"] }),
    changedFiles: ["src/gate.ts"],
    verification: { status: "passed", summary: "Looked at it" },
  });
  await c.agent("work_record_knowledge", {
    projectRoot,
    idempotencyKey: "rule",
    kind: "gotcha",
    title: "The gate sticks",
    body: "Lift the gate before it is pushed.",
    tags: ["gate"],
  });
  const page = { projectRoot, slug: "gates" };
  await c.agent("work_request_knowledge_page_update", { ...page, title: "Gates", question: "Which are shut?" });
  const sections = [{ heading: "North", content: "Shut at dusk.", sourceSessionIds: [sessionId] }];
  await c.agent("work_save_knowledge_page", { ...page, idempotencyKey: "page", sections });
  return { c, sessionId };
}

/** For the entries that take a newer copy; it is made before the damage, whose file would be refused. */
async function newerCopy({ c, sessionId }: World): Promise<Answered> {
  const other = await entryComputer({ tracked: false });
  await carry(c, other);
  await editSession(other, sessionId, workSummary({ outcomes: ["Pruned twice"] }));
  tick();
  return { bundle: await other.file(), remap: [{ from: other.root, to: c.root }] };
}

/** Damages every filled cell of the column. */
export function damageColumn({ c }: World, column: string, damage: Damage): void {
  const [table, name] = column.split(".") as [string, string];
  const db = c.store.databaseHandle;
  const cell = db.prepare(`SELECT ${name} AS text FROM ${table} WHERE ${name} IS NOT NULL LIMIT 1`).get();
  if (!cell) throw new Error(`No row fills ${column}.`);
  const versions = db.prepare("SELECT 1 FROM pragma_table_info(?) WHERE name = 'vv'").get(table)
    ? (db.prepare(`SELECT id, vv FROM ${table}`).all() as Answered[])
    : [];
  db.prepare(`UPDATE ${table} SET ${name} = ? WHERE ${name} IS NOT NULL`).run(damagedText(String(cell.text), damage));
  // Nobody's edit: the count of each record stays.
  for (const { id, vv } of versions) db.prepare(`UPDATE ${table} SET vv = ? WHERE id = ?`).run(vv, id);
}

const line = (value: unknown): string => JSON.stringify(value) ?? "nothing";
const ofSession =
  (pick: (session: Answered) => unknown) =>
  async ({ c, sessionId }: World) =>
    line(pick((await c.person("GET", `/sessions/${sessionId}`)).session));

/** What an entry shows of the damaged cell alone, in one line. */
export const ENTRIES: Readonly<Record<string, Readonly<Record<string, (world: World) => Promise<string>>>>> = {
  "GET /api/sessions/:sessionId": {
    "sessions.verification_json": ofSession(({ verification }) => verification),
    "sessions.changed_files_json": ofSession(({ changedFiles }) => changedFiles),
  },
  "GET /api/knowledge?projectRoot=:projectRoot": {
    "knowledge.tags_json": async ({ c }) => line((await c.knowledge("active")).map(({ tags }) => tags)),
  },
  "GET /api/knowledge-pages/:pageId/versions/:versionId": {
    "knowledge_page_versions.sections_json": async ({ c }) => {
      const { id, page } = c.store.databaseHandle
        .prepare("SELECT id, page_id AS page FROM knowledge_page_versions")
        .get() as Answered;
      const { version } = await c.person("GET", `/knowledge-pages/${page}/versions/${id}`);
      return line({ sections: version.sections.length, unreadable: version.unreadable });
    },
  },
  "GET /api/graph?projectRoot=:projectRoot": {
    "sessions.changed_files_json": async ({ c }) => {
      const { nodes } = await c.person("GET", `/graph?${c.project}`);
      return line(nodes.find(({ kind }: Answered) => kind === "session").metadata.changedFilesCount);
    },
  },
  work_get_context: {
    "sessions.verification_json": async ({ c }) =>
      line((await c.agent("work_get_context", { projectRoot: c.root })).metadataFollowUps?.verificationMissing),
    "knowledge_pages.sections_json": async ({ c }) => {
      const { knowledgePages } = await c.agent("work_get_context", { projectRoot: c.root });
      return line(knowledgePages.map(({ content, unreadable }: Answered) => ({ content, unreadable })));
    },
  },
  work_search_knowledge: {
    "knowledge.tags_json": async ({ c }) =>
      line((await c.agent("work_search_knowledge", { projectRoot: c.root })).items.map(({ tags }: Answered) => tags)),
  },
  "POST /api/import": {
    "knowledge.tags_json": async ({ c }) => {
      const answer = await c.person("POST", "/import", { bundle: await c.file(), strategy: "newer-wins" });
      return line(answer.outcome ?? "the whole file is refused");
    },
  },
  [NEWER_COPY]: {
    "sessions.work_summary_json": async ({ c, sessionId, newer }) => {
      const { outcome } = await c.person("POST", "/import", { ...newer, strategy: "newer-wins" });
      const { session, events } = await c.person("GET", `/sessions/${sessionId}`);
      return line({
        outcome,
        now: session.workSummary?.outcomes,
        kept: /damaged|"previous":\["Pruned"\]/u.test(line(events)),
      });
    },
  },
};
