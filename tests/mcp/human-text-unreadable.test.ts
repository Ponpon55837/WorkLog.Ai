// A stored cell that cannot be read says nothing of who wrote a text: an Agent's write goes through, and is told.
import { describe, expect, it } from "vitest";
import {
  carry,
  editSession,
  entryComputer,
  tick,
  type Answered,
  type EntryComputer,
} from "../helpers/entry-computer.js";

const NOT_JSON = "{bad";
const fieldsOf = ({ replaced }: Answered): string[] => (replaced?.items ?? []).map(({ field }: Answered) => field);
const codesOf = ({ notes }: Answered): string[] => (notes?.items ?? []).map(({ code }: Answered) => code);
const run = (c: EntryComputer, sql: string, ...values: string[]) =>
  expect(Number(c.store.databaseHandle.prepare(sql).run(...values).changes)).toBeGreaterThan(0);

describe("a row of the history of a Knowledge item that cannot be read", () => {
  const update = (c: EntryComputer, knowledgeId: string, fields: object) => {
    tick();
    return c.agent("work_update_knowledge", { projectRoot: c.root, knowledgeId, ...fields });
  };
  /** An item that only an Agent wrote, whose last change is of its body and its tags. */
  const agents = async () => {
    const c = await entryComputer();
    const { knowledge } = await c.agent("work_record_knowledge", {
      projectRoot: c.root,
      idempotencyKey: "gates",
      kind: "gotcha",
      title: "Gates",
      body: "Gates are shut.",
      tags: ["gate"],
    });
    expect(fieldsOf(await update(c, knowledge.id, { body: "Gates stick.", tags: ["gate", "rust"] }))).toEqual([]);
    return { c, id: String(knowledge.id) };
  };
  const damage = (c: EntryComputer, column: string, value: string, rows = 1) =>
    run(
      c,
      `UPDATE knowledge_audit SET ${column} = ?
       WHERE sequence IN (SELECT sequence FROM knowledge_audit ORDER BY sequence DESC LIMIT ${rows})`,
      value,
    );
  const DAMAGED = [
    ["before_json", NOT_JSON],
    ["before_json", "null"],
    ["before_json", "7"],
    ["after_json", NOT_JSON],
    ["after_json", "null"],
    ["after_json", "[]"],
    ["changed_fields_json", NOT_JSON],
    ["changed_fields_json", "7"],
    ["changed_fields_json", '[7,"kind"]'],
  ] as const;

  it.each(DAMAGED)("tells every field written past it: %s = %s", async (column, value) => {
    const { c, id } = await agents();
    damage(c, column, value);
    const sent = { body: "Gates are open.", tags: [] };
    for (const _sent of ["first", "again"]) {
      const receipt = await update(c, id, sent);
      expect(receipt.outcome).toBe("knowledge_updated");
      expect(fieldsOf(receipt).sort()).toEqual(["body", "tags"]);
    }
  });

  it.each(DAMAGED)("tells a call that finds what it sends: %s = %s", async (column, value) => {
    const { c, id } = await agents();
    damage(c, column, value);
    expect(fieldsOf(await update(c, id, { body: "Gates stick." }))).toEqual(["body"]);
  });

  it.each(DAMAGED)(
    "is not passed over for an older row that says an Agent wrote it: %s = %s",
    async (column, value) => {
      const { c, id } = await agents();
      // The user takes the Agent's text away and writes it again: the text is the user's, as only these two rows say.
      for (const body of ["Theirs.", "Gates stick."]) {
        tick();
        const written = await c.person("PATCH", `/knowledge/${id}`, { projectRoot: c.root, body });
        expect(written.outcome).toBe("knowledge_updated");
      }
      damage(c, column, value, 2);
      expect(fieldsOf(await update(c, id, { body: "Gates are open." }))).toEqual(["body"]);
    },
  );

  it.each([
    ["before_json", "7"],
    ["before_json", '["gate",7]'],
    ["after_json", "7"],
    ["after_json", '["gate","rust",7]'],
  ])("tells the one list that cannot be read, and no other field: %s, tags = %s", async (column, tags) => {
    const { c, id } = await agents();
    run(
      c,
      `UPDATE knowledge_audit SET ${column} = json_set(${column}, '$.tags', json(?))
       WHERE sequence = (SELECT MAX(sequence) FROM knowledge_audit)`,
      tags,
    );
    // Every row that can be read says that an Agent wrote "gate".
    expect(fieldsOf(await update(c, id, { body: "Gates are open.", tags: ["rust"] }))).toEqual(["tags"]);
  });

  it.each(["7", '["gate",7]'])("tells the list of the item itself, once it is replaced: tags = %s", async (tags) => {
    const { c, id } = await agents();
    run(c, "UPDATE knowledge SET tags_json = ? WHERE id = ?", tags, id);
    expect(fieldsOf(await update(c, id, { tags: ["open"] }))).toEqual(["tags"]);
  });
});

describe("a version that cannot be read", () => {
  it.each([NOT_JSON, "null", "7", "{}", "[null]", '[{"heading":7,"content":"Shut."}]'])(
    "of a page is told as one that may hold the user's words: %s",
    async (sections) => {
      const c = await entryComputer();
      const source = await c.finalize("work");
      await c.agent("work_request_knowledge_page_update", {
        projectRoot: c.root,
        slug: "gates",
        title: "Gates",
        question: "Which are shut?",
      });
      const save = (content: string) => {
        tick();
        return c.agent("work_save_knowledge_page", {
          projectRoot: c.root,
          slug: "gates",
          idempotencyKey: content,
          sections: [{ heading: "Gates", content, sourceSessionIds: [source] }],
        });
      };
      expect(codesOf(await save("Gates are shut."))).toEqual([]);
      expect(codesOf(await save("Gates stick."))).toEqual([]);
      run(c, "UPDATE knowledge_page_versions SET sections_json = ?", sections);
      const receipt = await save("Gates are open.");
      expect(receipt.outcome).toBe("knowledge_page_saved");
      expect(codesOf(receipt)).toEqual(["earlier_version_text"]);
    },
  );

  it.each([NOT_JSON, "null", "7", '{"overrides":7}'])(
    "of the words over a report is told as one that may hold some: %s",
    async (state) => {
      const c = await entryComputer();
      const source = await c.finalize("work");
      const publish = async () => {
        tick();
        const { request } = await c.agent("work_request_report_synthesis", {
          period: "day",
          projectId: await c.projectId(),
          idempotencyKey: `ask ${Date.now()}`,
        });
        return c.agent("work_save_report_summary", {
          requestId: request.id,
          title: "The day",
          executiveSummary: "One work.",
          highlights: [{ title: "Outcome", detail: "Done.", sourceSessionIds: [source] }],
          risks: [],
          decisions: [],
          nextSteps: [],
          sourceSessionIds: [source],
          generatedByAgent: "test",
          promptVersion: "4",
        });
      };
      const pin = async ({ summary }: Answered) =>
        expect(
          await c.person("PATCH", `/reports/summaries/${summary.id}/presentation`, {
            expectedRevision: 0,
            state: { pinned: ["highlights"], hidden: [], overrides: [] },
          }),
        ).toMatchObject({ outcome: "report_presentation" });
      await pin(await publish());
      const second = await publish();
      expect(codesOf(second)).toEqual([]);
      await pin(second);
      run(c, "UPDATE report_presentations SET state_json = ?", state);
      expect(codesOf(await publish())).toEqual(["earlier_version_text"]);
    },
  );
});

describe("a cell of a Session that cannot be read", () => {
  const rename = (c: EntryComputer, sessionId: string, title: string) =>
    c.agent("work_update_session_title", { sessionId, title });
  const MARKS = ["7", "null", '"title"', "[7]", '{"title":7}', '{"title":"zz"}', '{"title":null,"title.quiet":7}'];

  it.each(MARKS)("proves nothing where it is the marks: %s", async (marks) => {
    const c = await entryComputer();
    const id = await c.finalize("work");
    run(c, "UPDATE sessions SET request_fingerprint = json_set(request_fingerprint, '$.marks', json(?))", marks);
    expect(fieldsOf(await rename(c, id, "Title Y"))).toEqual(["title"]);
    expect(await rename(c, id, "Title Z")).not.toHaveProperty("replaced");
  });

  it.each(MARKS)("stops no import where it is the marks: %s", async (marks) => {
    const [one, two] = [await entryComputer(), await entryComputer({ tracked: false })];
    const id = await one.finalize("work");
    await carry(one, two);
    await rename(two, id, "Title Y");
    run(two, "UPDATE sessions SET request_fingerprint = json_set(request_fingerprint, '$.marks', json(?))", marks);
    await carry(two, one);
    tick();
    await rename(one, id, "Title Z");
    await carry(one, two);
    expect(fieldsOf(await rename(two, id, "Title W"))).toEqual(["title"]);
  });

  it("proves nothing and stops no import where it is the whole cell", async () => {
    const [one, two] = [await entryComputer(), await entryComputer({ tracked: false })];
    const id = await one.finalize("work");
    await carry(one, two);
    for (const c of [one, two]) run(c, "UPDATE sessions SET request_fingerprint = ?", '{"wiUpdateLog":2,bad');
    tick();
    expect(fieldsOf(await rename(one, id, "Title Y"))).toEqual(["title"]);
    await carry(one, two);
    expect(fieldsOf(await rename(two, id, "Title Z"))).toEqual(["title"]);
  });

  it("is not an old event that never had details", async () => {
    const c = await entryComputer();
    const id = await c.finalize("work", { events: [{ type: "note", summary: "Synthetic note." }] });
    run(
      c,
      `UPDATE work_events SET origin = 'unverified', details_json = NULL,
         occurred_at = (SELECT updated_at FROM sessions) WHERE summary = 'Synthetic note.'`,
    );
    expect(await rename(c, id, "Work work")).not.toHaveProperty("replaced");
  });

  it.each([NOT_JSON, "7", '{"previous":"HUMAN","source":"agent"}', '{"previous":"HUMAN","source":"agent","field":7}'])(
    "is told again where it is what the last write replaced: %s",
    async (details) => {
      const c = await entryComputer();
      const id = await c.finalize("work");
      await editSession(c, id, { title: "HUMAN title" });
      tick();
      expect(fieldsOf(await rename(c, id, "Title Y"))).toEqual(["title"]);
      run(
        c,
        "UPDATE work_events SET details_json = ? WHERE occurred_at = (SELECT updated_at FROM sessions) AND origin IS NOT NULL",
        details,
      );
      expect(fieldsOf(await rename(c, id, "Title Y"))).toEqual(details === "7" ? [] : ["title"]);
    },
  );

  it.each([NOT_JSON, "null", "7"])("stops no write where it is the verification or its history: %s", async (text) => {
    const c = await entryComputer();
    const id = await c.finalize("work");
    await editSession(c, id, { verification: { status: "failed", summary: "HUMAN check" } });
    const verify = (summary: string) => {
      tick();
      return c.agent("work_update_session_metadata", { sessionId: id, verification: { status: "passed", summary } });
    };
    expect(fieldsOf(await verify("Agent check"))).toEqual(["verification"]);
    run(c, "UPDATE session_verification_updates SET previous_json = ?, resulting_json = ?", text, text);
    expect(fieldsOf(await verify("Agent check"))).toEqual(["verification"]);
    run(c, "UPDATE sessions SET verification_json = ?", text);
    expect((await verify("Agent check again")).outcome).toBe("updated");
  });
});
