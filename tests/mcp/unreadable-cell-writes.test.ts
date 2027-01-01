// A stored value nobody can read is no empty one: a write of a part of it is refused, and a write of the whole of it is
// stored with the old text kept in the history. Asked as an Agent asks over MCP and a person over REST.
import { describe, expect, it } from "vitest";
import {
  carry,
  editSession,
  entryComputer,
  tick,
  workSummary,
  type Answered,
  type EntryComputer,
} from "../helpers/entry-computer.js";

const NOT_JSON = "{";
const SUMMARIES = [NOT_JSON, "7", "null", '{"nextSteps":7,"decisions":["Keep C"],"outcomes":["Built."]}'];
const LISTS = [NOT_JSON, "7", "null", '{"path":7}'];

const cell = (c: EntryComputer, table: string, column: string, id: string): string | null =>
  (c.store.databaseHandle.prepare(`SELECT ${column} AS text FROM ${table} WHERE id = ?`).get(id) as Answered).text;
const damage = (c: EntryComputer, table: string, column: string, id: string, text: string) =>
  expect(c.store.databaseHandle.prepare(`UPDATE ${table} SET ${column} = ? WHERE id = ?`).run(text, id).changes).toBe(
    1,
  );
/** What the history of a Session keeps of the values nobody could read. */
const keptTexts = (c: EntryComputer): Answered[] =>
  c.store.databaseHandle
    .prepare(
      `SELECT details_json ->> 'field' AS field, details_json ->> '$.previous.unreadable' AS text, origin
       FROM work_events WHERE details_json -> '$.previous.unreadable' IS NOT NULL ORDER BY field, occurred_at`,
    )
    .all()
    .map((row) => ({ ...row }));
/** Every row of the project but what a read may leave behind. */
const stored = (c: EntryComputer) =>
  ["sessions", "work_events", "outstanding_items", "session_decisions", "session_work_summary_updates"].map((table) =>
    c.store.databaseHandle.prepare(`SELECT * FROM ${table} ORDER BY id`).all(),
  );
const revision = async (c: EntryComputer, id: string) =>
  (await c.person("GET", `/sessions/${id}`)).session.writeRevision as string;

const LISTED = workSummary({ outcomes: ["Built."], decisions: ["Use blue", "Keep C"], nextSteps: ["Paint", "Sand"] });

describe("a work summary nobody can read", () => {
  const damaged = async (text: string) => {
    const c = await entryComputer();
    const id = await c.finalize("work", LISTED);
    damage(c, "sessions", "work_summary_json", id, text);
    tick();
    return { c, id };
  };

  it.each(SUMMARIES)("takes no single section, whoever sends it: %s", async (text) => {
    const { c, id } = await damaged(text);
    const before = stored(c);
    const refused = { outcome: "stored_value_unreadable", field: "workSummary" };
    const part = {
      sessionId: id,
      idempotencyKey: "part",
      mode: "patch",
      workSummary: { outcomes: ["Built and painted."] },
    };
    expect(await c.agent("work_update_session_work_summary", part)).toMatchObject({
      ...refused,
      say: expect.stringContaining("mode=replace"),
    });
    const saved = await c.person("PUT", `/sessions/${id}/edits`, {
      idempotencyKey: "one-section",
      baseVersion: await revision(c, id),
      title: "Another title",
      workSummary: { outcomes: ["Built and painted."] },
    });
    expect(saved).toMatchObject({ code: "conflict", details: refused });
    expect(stored(c)).toEqual(before);
  });

  it.each(SUMMARIES)("is replaced by a whole one, and its text is kept: %s", async (text) => {
    const { c, id } = await damaged(text);
    const sent = { sessionId: id, idempotencyKey: "whole", mode: "replace", ...LISTED };
    const first = await c.agent("work_update_session_work_summary", sent);
    expect(first).toMatchObject({ outcome: "work_summary_updated" });
    expect(JSON.parse(cell(c, "sessions", "work_summary_json", id)!)).toMatchObject({ outcomes: ["Built."] });
    expect(keptTexts(c)).toEqual([{ field: "workSummary", text, origin: "server" }]);
    // The text may be a person's, so the Agent is told of it, and told again when it sends the same.
    expect((first.replaced?.items ?? []).length).toBeGreaterThan(0);
    tick();
    expect((await c.agent("work_update_session_work_summary", sent)).replaced).toEqual(first.replaced);
    expect(keptTexts(c)).toHaveLength(1);
  });

  it.each(SUMMARIES)("is replaced by the five sections a person saves, and its text is kept: %s", async (text) => {
    const { c, id } = await damaged(text);
    await editSession(c, id, { workSummary: LISTED.workSummary });
    expect(keptTexts(c)).toEqual([{ field: "workSummary", text, origin: "server" }]);
  });

  it("is left as it is by a write of something else", async () => {
    const { c, id } = await damaged(NOT_JSON);
    await editSession(c, id, { title: "Another title" });
    tick();
    await c.agent("work_update_session_metadata", { sessionId: id, changedFiles: ["src/a.ts"] });
    expect(cell(c, "sessions", "work_summary_json", id)).toBe(NOT_JSON);
    expect(keptTexts(c)).toEqual([]);
  });

  it("keeps the text of the history through an export and an import", async () => {
    const { c, id } = await damaged(SUMMARIES[2]!);
    await editSession(c, id, { workSummary: LISTED.workSummary });
    const other = await entryComputer({ tracked: false });
    await carry(c, other);
    expect(keptTexts(other)).toMatchObject([{ field: "workSummary", text: SUMMARIES[2] }]);
    await carry(other, c);
    expect(keptTexts(c)).toHaveLength(1);
  });

  it("masks a secret in the text it keeps", async () => {
    const secret = `ghp_${"D".repeat(36)}`;
    const { c, id } = await damaged(`{"outcomes":["key ${secret}"`);
    await editSession(c, id, { workSummary: LISTED.workSummary });
    expect(keptTexts(c)).toHaveLength(1);
    expect(keptTexts(c)[0]!.text).not.toContain(secret);
  });
});

describe("a list of changed files nobody can read", () => {
  const COLUMNS = {
    changedFiles: "changed_files_json",
    changedFilesProvenance: "changed_files_provenance_json",
    changedFileChanges: "changed_file_changes_json",
  } as const;
  const fields = Object.keys(COLUMNS) as Array<keyof typeof COLUMNS>;
  const damaged = async (field: keyof typeof COLUMNS, text: string) => {
    const c = await entryComputer();
    const id = await c.finalize("work", {
      changedFiles: ["src/a.ts"],
      changedFilesProvenance: [{ path: "src/a.ts", sources: ["agent"] }],
      changedFileChanges: [{ path: "src/a.ts", status: "modified" }],
    });
    damage(c, "sessions", COLUMNS[field], id, text);
    tick();
    return { c, id };
  };
  const update = (c: EntryComputer, sessionId: string, sent: object) =>
    c.agent("work_update_session_metadata", { sessionId, ...sent });
  const CASES = fields.flatMap((field) => LISTS.map((text) => [field, text] as const));

  it.each(CASES)("takes no merge: %s = %s", async (field, text) => {
    const { c, id } = await damaged(field, text);
    const before = stored(c);
    const merge = {
      changedFiles: ["src/b.ts"],
      changedFileChanges: [{ path: "src/b.ts", status: "added" }],
      changedFilesMode: "merge",
    };
    expect(await update(c, id, merge)).toMatchObject({ outcome: "stored_value_unreadable", field });
    expect(await c.person("PATCH", `/sessions/${id}/metadata`, merge)).toMatchObject({
      outcome: "stored_value_unreadable",
      field,
    });
    expect(stored(c)).toEqual(before);
  });

  it.each(CASES)("takes a whole list; a column that was not sent keeps its text: %s = %s", async (field, text) => {
    const { c, id } = await damaged(field, text);
    expect((await update(c, id, { changedFiles: ["src/b.ts"] })).outcome).toBe("updated");
    expect(JSON.parse(cell(c, "sessions", "changed_files_json", id)!)).toEqual(["src/b.ts"]);
    const sent = field === "changedFiles";
    expect(cell(c, "sessions", COLUMNS[field], id) === text).toBe(!sent);
    expect(keptTexts(c)).toEqual(sent ? [{ field, text, origin: "server" }] : []);
  });
});

describe("a start record nobody can read", () => {
  it.each([
    ["work_summary_json", "workSummary"],
    ["changed_files_provenance_json", "changedFilesProvenance"],
  ])("is finished by a whole one, and its text is kept: %s", async (column, field) => {
    const c = await entryComputer();
    const id = await c.finalize("work", { ...LISTED, verification: { status: "in_progress" } });
    damage(c, "sessions", column, id, NOT_JSON);
    tick();
    expect(await c.finalize("work", LISTED)).toBe(id);
    expect(cell(c, "sessions", column, id)).not.toBe(NOT_JSON);
    expect(keptTexts(c)).toEqual([{ field, text: NOT_JSON, origin: "server" }]);
  });
});

describe("a verification nobody can read", () => {
  it.each([NOT_JSON, "7", '{"status":7}'])("is replaced, and its text is kept: %s", async (text) => {
    const c = await entryComputer();
    const sessionId = await c.finalize("work");
    damage(c, "sessions", "verification_json", sessionId, text);
    tick();
    const answer = await c.agent("work_update_session_metadata", { sessionId, verification: { status: "failed" } });
    expect(answer.outcome).toBe("updated");
    expect(keptTexts(c)).toEqual([{ field: "verification", text, origin: "server" }]);
  });
});

describe("the sections of a page nobody can read", () => {
  it.each([NOT_JSON, "7", '[{"heading":7,"content":"Shut."}]'])("take no single one: %s", async (text) => {
    const c = await entryComputer();
    const source = await c.finalize("work");
    const page = { projectRoot: c.root, slug: "gates" };
    await c.agent("work_request_knowledge_page_update", { ...page, title: "Gates", question: "Which are shut?" });
    const section = (content: string) => ({ heading: "Gates", content, sourceSessionIds: [source] });
    const save = (idempotencyKey: string, more: object) =>
      c.agent("work_save_knowledge_page", { ...page, idempotencyKey, ...more });
    await save("one", { sections: [section("Shut.")] });
    const { id } = c.store.databaseHandle.prepare("SELECT id FROM knowledge_pages").get() as Answered;
    damage(c, "knowledge_pages", "sections_json", id, text);
    tick();
    const { reviewToken } = await c.agent("work_get_knowledge_page_context", page);
    const part = { reviewToken, upsertSections: [section("Open.")] };
    expect(await save("two", part)).toMatchObject({ outcome: "stored_value_unreadable", field: "sections" });
    expect(cell(c, "knowledge_pages", "sections_json", id)).toBe(text);
    expect((await save("three", { sections: [section("Open.")] })).outcome).toBe("knowledge_page_saved");
    expect(cell(c, "knowledge_pages", "sections_json", id)).toContain("Open.");
  });
});

describe("a list of a Knowledge item nobody can read", () => {
  const COLUMNS = { tags: "tags_json", references: "references_json", appliesTo: "applies_to_json" } as const;
  const CASES = (Object.keys(COLUMNS) as Array<keyof typeof COLUMNS>).flatMap((field) =>
    [NOT_JSON, "7", '["gate",7]'].map((text) => [field, text] as const),
  );
  const damaged = async (field: keyof typeof COLUMNS, text: string) => {
    const c = await entryComputer();
    const { knowledge } = await c.agent("work_record_knowledge", {
      projectRoot: c.root,
      idempotencyKey: "gates",
      kind: "gotcha",
      title: "Gates",
      body: "Gates are shut.",
      tags: ["gate"],
    });
    const id = String(knowledge.id);
    damage(c, "knowledge", COLUMNS[field], id, text);
    tick();
    return { c, id };
  };

  it.each(CASES)("is left as it is by an edit of the title, whoever makes it: %s = %s", async (field, text) => {
    const { c, id } = await damaged(field, text);
    await c.agent("work_update_knowledge", { projectRoot: c.root, knowledgeId: id, title: "Gates A" });
    tick();
    await c.person("PATCH", `/knowledge/${id}`, { projectRoot: c.root, title: "Gates B" });
    tick();
    await c.person("PATCH", `/knowledge/${id}`, { projectRoot: c.root, status: "archived" });
    expect(cell(c, "knowledge", COLUMNS[field], id)).toBe(text);
    const history = (await c.knowledgeHistory(id)).filter(({ action }) => action !== "created");
    expect(history).toHaveLength(3);
    for (const { before, after, changedFields } of history) {
      expect([before[field], after[field]]).toEqual([{ unreadable: text }, { unreadable: text }]);
      expect(changedFields).not.toContain(field);
    }
  });

  it.each(CASES)("is replaced by an empty one that is sent, and its text is kept: %s = %s", async (field, text) => {
    const { c, id } = await damaged(field, text);
    await c.agent("work_update_knowledge", { projectRoot: c.root, knowledgeId: id, [field]: [] });
    expect(cell(c, "knowledge", COLUMNS[field], id)).toBe("[]");
    const other = await entryComputer({ tracked: false });
    await carry(c, other);
    for (const computer of [c, other]) {
      const change = (await computer.knowledgeHistory(id)).find(({ action }) => action === "updated")!;
      expect(change.changedFields).toEqual([field]);
      expect([change.before[field], change.after[field]]).toEqual([{ unreadable: text }, []]);
    }
  });
});
