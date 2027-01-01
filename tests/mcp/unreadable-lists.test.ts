// The lists of a work summary nobody can read are its rows: a write, an import or an upgrade takes none off for it.
// Asked as an Agent asks over MCP, a person over REST and another computer by its file.
import { describe, expect, it } from "vitest";
import type { ProjectDataImportPreview } from "../../packages/core/src/index.js";
import {
  carry,
  editSession,
  entryComputer,
  tick,
  workSummary,
  type Answered,
  type EntryComputer,
} from "../helpers/entry-computer.js";
import { choicesOf } from "../helpers/import-choices.js";

const SUMMARIES = [
  "{",
  "7",
  "null",
  '{"nextSteps":7,"decisions":["Use blue"]}',
  '{"decisions":"x","nextSteps":["Paint"]}',
];
const LISTED = workSummary({ decisions: ["Use blue", "Keep C"], nextSteps: ["Paint", "Sand", "Ship"] });
const SHORTER = workSummary({ decisions: ["Keep C"], nextSteps: ["Sand"] });

const all = (c: EntryComputer, sql: string, ...values: string[]): Answered[] =>
  c.store.databaseHandle.prepare(sql).all(...values) as Answered[];
const run = (c: EntryComputer, sql: string, ...values: string[]) => c.store.databaseHandle.prepare(sql).run(...values);
/** Nobody's edit: the count of the record stays. */
function damage(c: EntryComputer, text: string): void {
  const [{ vv }] = all(c, "SELECT vv FROM sessions") as [Answered];
  run(c, "UPDATE sessions SET work_summary_json = ?", text);
  run(c, "UPDATE sessions SET vv = ?", vv);
  expect(all(c, "SELECT vv, work_summary_json AS text FROM sessions")).toEqual([{ vv, text }]);
}
/** Each item with its status and whether it is on the list. */
const items = (c: EntryComputer) =>
  all(
    c,
    "SELECT text, status, retired_at AS left FROM outstanding_items ORDER BY retired_at IS NOT NULL, position",
  ).map(({ text, status, left }) => `${left ? "off" : "on"} ${status} ${text}`);
const decisions = (c: EntryComputer) =>
  all(c, "SELECT text, retired_at AS left FROM session_decisions ORDER BY retired_at IS NOT NULL, position").map(
    ({ text, left }) => `${left ? "off" : "on"} ${text}`,
  );
const KEPT = {
  items: ["on pending Sand", "off pending Paint", "off pending Ship"],
  decisions: ["on Keep C", "off Use blue"],
};
const TOLD =
  "Tell the user: the 2 items you left off nextSteps are not closed, they are still pending; the 1 decision you left off is not deleted. Still to do: put it back in nextSteps. Done: resolvedOutstandingItemIds. Not needed: ask the user to close it in the Web UI.";
const state = (c: EntryComputer) => ({ items: items(c), decisions: decisions(c) });
const noteOf = (answer: Answered) =>
  (answer.notes?.items ?? []).find(({ code }: Answered) => code === "list_was_unreadable");
const damaged = async (text: string, more: object = {}) => {
  const c = await entryComputer();
  const id = await c.finalize("work", { ...LISTED, ...more });
  damage(c, text);
  tick();
  return { c, id };
};

describe("a whole summary over one nobody can read", () => {
  it.each(SUMMARIES)("leaves what an Agent does not list pending, and says so each time: %s", async (text) => {
    const { c, id } = await damaged(text);
    const sent = { sessionId: id, idempotencyKey: "whole", mode: "replace", ...SHORTER };
    const first = await c.agent("work_update_session_work_summary", sent);
    expect(state(c)).toEqual(KEPT);
    expect(noteOf(first).say).toBe(TOLD);
    tick();
    const again = await c.agent("work_update_session_work_summary", sent);
    expect(noteOf(again)).toEqual(noteOf(first));
    expect(state(c)).toEqual(KEPT);
  });

  it("says only the half that kept anything, in the right number", async () => {
    const said = async (sections: Parameters<typeof workSummary>[0]) => {
      const { c, id } = await damaged("{");
      const sent = { sessionId: id, idempotencyKey: "half", mode: "replace", ...workSummary(sections) };
      return noteOf(await c.agent("work_update_session_work_summary", sent))?.say;
    };
    const decisions = ["Use blue", "Keep C"];
    const nextSteps = ["Paint", "Sand", "Ship"];
    expect(await said({ decisions, nextSteps: ["Paint", "Sand"] })).toBe(
      "Tell the user: the 1 item you left off nextSteps is not closed, it is still pending. Still to do: put it back in nextSteps. Done: resolvedOutstandingItemIds. Not needed: ask the user to close it in the Web UI.",
    );
    expect(await said({ decisions: [], nextSteps })).toBe(
      "Tell the user: the 2 decisions you left off are not deleted.",
    );
    expect(await said({ decisions, nextSteps })).toBeUndefined();
  });

  it.each(SUMMARIES)("leaves what a person does not list pending, and says so: %s", async (text) => {
    const { c, id } = await damaged(text);
    const { session } = await c.person("GET", `/sessions/${id}`);
    const sent = { idempotencyKey: "whole", baseVersion: session.writeRevision, ...SHORTER };
    const first = await c.person("PUT", `/sessions/${id}/edits`, sent);
    expect(first).toMatchObject({ outcome: "session_edits_saved", keptUnlisted: { items: 2, decisions: 1 } });
    expect(state(c)).toEqual(KEPT);
    tick();
    expect((await c.person("PUT", `/sessions/${id}/edits`, sent)).keptUnlisted).toEqual(first.keptUnlisted);
    expect(state(c)).toEqual(KEPT);
  });

  it.each(SUMMARIES)("leaves what the end of started work does not list pending: %s", async (text) => {
    const { c } = await damaged(text, { verification: { status: "in_progress" } });
    const sent = {
      projectRoot: c.root,
      idempotencyKey: "work",
      title: "Work done",
      summary: "Synthetic work.",
      changedFiles: [],
      verification: { status: "passed" },
      ...SHORTER,
    };
    const first = await c.agent("work_finalize_session", sent);
    expect(state(c)).toEqual(KEPT);
    expect(noteOf(first).say).toBe(TOLD);
    tick();
    expect(noteOf(await c.agent("work_finalize_session", sent))).toEqual(noteOf(first));
  });

  it("closes and deletes as ever where the summary can be read", async () => {
    const { c, id } = await damaged(JSON.stringify(LISTED.workSummary));
    const sent = { sessionId: id, idempotencyKey: "whole", mode: "replace", ...SHORTER };
    expect(noteOf(await c.agent("work_update_session_work_summary", sent))).toBeUndefined();
    expect(items(c)).toEqual(["on pending Sand", "off not_needed Paint", "off not_needed Ship"]);
  });

  it("follows the list again from the next write on", async () => {
    const { c, id } = await damaged("{");
    await editSession(c, id, SHORTER);
    await editSession(c, id, workSummary({ decisions: ["Keep C"], nextSteps: ["Sand", "Paint"] }));
    expect(items(c)).toEqual(["on pending Sand", "on pending Paint", "off pending Ship"]);
  });
});

describe("an import beside a summary nobody can read", () => {
  /** Two computers with the same work. */
  const twins = async () => {
    const a = await entryComputer();
    const id = await a.finalize("work", LISTED);
    const b = await entryComputer({ tracked: false });
    await carry(a, b);
    return { a, b, id };
  };

  it.each(SUMMARIES)("keeps the rows of the copy that stays: %s", async (text) => {
    const { a, b, id } = await twins();
    const before = state(b);
    await editSession(b, id, { title: "Newer here" });
    damage(b, text);
    await carry(a, b);
    expect(state(b)).toEqual(before);
    // Again, where the file also names an item of its own.
    run(
      a,
      "UPDATE outstanding_items SET status = 'completed', updated_at = '2030-01-02T00:00:00.000Z' WHERE text = 'Ship'",
    );
    await carry(a, b);
    expect(items(b).filter((line) => line.startsWith("off"))).toEqual([]);
    expect(decisions(b)).toEqual(before.decisions);
  });

  it.each(SUMMARIES)("follows the list of the copy it takes: %s", async (text) => {
    const { a, b, id } = await twins();
    damage(b, text);
    await editSession(a, id, SHORTER);
    await carry(a, b);
    expect(state(b)).toEqual(state(a));
  });

  it.each(SUMMARIES)(
    "keeps the summary and the decisions here where the file chosen holds a summary nobody can read: %s",
    async (text) => {
      const { a, b, id } = await twins();
      await editSession(b, id, workSummary({ decisions: ["Use blue", "Keep C", "Two coats"], nextSteps: ["Sand"] }));
      await editSession(a, id, { title: "Newer there" });
      tick();
      await editSession(a, id, { title: "Newer again" });
      damage(a, text);
      const bundle = await a.file();
      const asked = { bundle, remap: [{ from: a.root, to: b.root }], strategy: "newer-wins" };
      const preview = (await b.person("POST", "/import/preview", asked)) as ProjectDataImportPreview;
      await b.person("POST", "/import", { ...asked, choices: choicesOf(preview, "file") });
      const { session } = await b.person("GET", `/sessions/${id}`);
      expect(session).toMatchObject({
        title: "Newer again",
        workSummary: { decisions: ["Use blue", "Keep C", "Two coats"] },
      });
      expect(session).not.toHaveProperty("unreadable");
      expect(decisions(b)).toEqual(["on Use blue", "on Keep C", "on Two coats"]);
    },
  );

  it.each(SUMMARIES)("keeps the rows where the file has items and not their Session: %s", async (text) => {
    const { a, b } = await twins();
    const before = state(b);
    damage(b, text);
    const bundle = await a.file();
    for (const row of bundle.tables.outstanding_items) delete row.retired_at;
    for (const [table, column] of [
      ["sessions", "id"],
      ["session_decisions", "session_id"],
      ["work_events", "session_id"],
    ] as const)
      bundle.tables[table] = bundle.tables[table].filter((row: Answered) => row[column] === null);
    const remap = [{ from: a.root, to: b.root }];
    const answer = await b.person("POST", "/import", { bundle, remap, strategy: "newer-wins" });
    expect(answer.outcome, JSON.stringify(answer)).toBe("project_data_imported");
    expect(state(b)).toEqual(before);
  });
});

describe("an import beside a decision whose rest nobody can read", () => {
  const LEFT = {
    workSummary: {
      ...LISTED.workSummary,
      decisions: [
        { text: "Use blue", origin: "user_requested", places: [{ place: "Wall", nextStep: 0 }] },
        { text: "Keep C", origin: "user_requested", places: [{ place: "Door", nextStep: 1 }] },
      ],
    },
  };
  const left = (c: EntryComputer) =>
    all(c, "SELECT text, left_json AS left FROM session_decisions WHERE retired_at IS NULL ORDER BY position");

  it.each(["{}", "7", '{"items":7}', '{"items":[7]}'])("leaves out that one and takes the rest: %s", async (text) => {
    const a = await entryComputer();
    const id = await a.finalize("work", LEFT);
    const b = await entryComputer({ tracked: false });
    await carry(a, b);
    run(b, "UPDATE session_decisions SET left_json = ? WHERE text = 'Use blue'", text);
    const other = await a.finalize("other", workSummary({ nextSteps: ["Another"] }));
    await editSession(a, id, { title: "Newer there" });
    await a.agent("work_update_session_work_summary", {
      sessionId: id,
      idempotencyKey: "left",
      mode: "patch",
      workSummary: {
        decisions: [
          LEFT.workSummary.decisions[0],
          { text: "Keep C", origin: "user_requested", places: [{ place: "Door" }] },
        ],
      },
    });
    const answer = await carry(a, b);
    expect(answer.conflictDetails).toMatchObject([{ table: "session_decisions", category: "blocked" }]);
    expect(left(b)).toEqual([
      { text: "Use blue", left: text },
      { text: "Keep C", left: '{"items":[]}' },
    ]);
    expect((await b.person("GET", `/sessions/${id}`)).session.title).toBe("Newer there");
    expect((await b.person("GET", `/sessions/${other}`)).session.id).toBe(other);
  });

  it.each(["{}", '{"items":[7]}'])("keeps its text where an answer replaces it: %s", async (text) => {
    const c = await entryComputer();
    const id = await c.finalize("work", LEFT);
    run(c, "UPDATE session_decisions SET left_json = ?", text);
    tick();
    const more = workSummary({ nextSteps: ["Paint", "Sand", "Ship", "Oil"] }).workSummary.nextSteps;
    await c.agent("work_update_session_work_summary", {
      sessionId: id,
      idempotencyKey: "left",
      mode: "patch",
      workSummary: {
        decisions: [LEFT.workSummary.decisions[0], { text: "Keep C", origin: "user_requested" }],
        nextSteps: more,
      },
    });
    // The one nothing was said of stays as it is, though the list has more work than before.
    expect(left(c)).toEqual([
      { text: "Use blue", left: expect.stringMatching(/^\{"items":\["[^"]+"\]\}$/) },
      { text: "Keep C", left: text },
    ]);
    const kept = all(
      c,
      "SELECT details_json ->> '$.previous.unreadable' AS text FROM work_events WHERE details_json ->> 'field' = 'decisionLeft'",
    );
    expect(kept.map((row) => row.text)).toEqual([text]);
  });
});
