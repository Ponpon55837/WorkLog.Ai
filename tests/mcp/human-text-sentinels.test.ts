/*
 * A text of its own in every field a person can write in the web editor, on every Session, against every write an Agent
 * can make (an import: human-text-imported.test.ts):
 *
 *   ∀ field f of the editor, ∀ write w:  the text of f is in the record or in its history
 *                                      ∧ (the text of f is in f now ∨ f ∈ receipt.replaced)
 *   the step the person added is pending
 */
import { afterAll, describe, expect, it } from "vitest";
import type { Answered } from "../helpers/entry-computer.js";
import { EDITOR_FIELDS, editorParts, heldIn, type EditorField } from "../helpers/editor-text-fields.js";
import {
  callOf,
  KNOWLEDGE_WRITES,
  operationOf,
  REGISTERED_WRITES,
  REQUEST_WRITES,
  SESSION_WRITES,
} from "../helpers/mcp-write-entries.js";
import { WriteWorlds, type WriteEntry, type WriteWorld } from "../helpers/write-world.js";
import { saveSessionEditsInputSchema } from "../../packages/schema/src/index.js";

const SECTIONS = ["outcomes", "scope", "decisions", "verification", "nextSteps"] as const;
const agentSections = Object.fromEntries(SECTIONS.map((section) => [section, [`Agent ${section}`]]));
const record = (w: WriteWorld, more: object) => ({
  projectRoot: w.root,
  idempotencyKey: "in place",
  title: "Agent title",
  summary: "Agent summary",
  changedFiles: [],
  verification: { status: "passed" as const, summary: "Agent check" },
  workSummary: agentSections,
  ...more,
});
const stored = (w: WriteWorld, status: "in_progress" | "passed") => {
  const saved = w.user.finalizeSession(record(w, { verification: { status } }) as never);
  if (saved.outcome !== "finalized") throw new Error(saved.outcome);
};

/** The registered entries, and the writes of a record's own text in every field and in place. */
const ENTRIES: Readonly<Record<string, WriteEntry>> = {
  ...SESSION_WRITES,
  ...KNOWLEDGE_WRITES,
  ...REQUEST_WRITES,
  "work_finalize_session that completes a start record": {
    given: (w) => stored(w, "in_progress"),
    input: (w) => record(w, { title: "Agent title again", summary: "Agent summary again" }),
  },
  "work_finalize_session of a record the person set back": {
    given: (w) => {
      stored(w, "passed");
      return { status: "in_progress" };
    },
    input: (w) => record(w, { title: "Agent title again", summary: "Agent summary again" }),
  },
  "work_update_session_work_summary of every section": {
    input: ({ ids }) => ({ sessionId: ids.first, idempotencyKey: "all", mode: "replace", workSummary: agentSections }),
  },
  "work_update_session_summary that adds": {
    input: ({ ids }) => ({ sessionId: ids.first, idempotencyKey: "add", mode: "append", summary: "Agent words." }),
  },
};

const sentinel = (sessionId: string, { path }: EditorField) => `human-${path}-${sessionId}`;

const idsIn = (w: WriteWorld) =>
  (w.user.databaseHandle.prepare("SELECT id FROM sessions ORDER BY id").all() as Array<{ id: string }>).map(
    ({ id }) => id,
  );

/** The person writes every field of every Session in the web editor. */
function writeAsPerson(w: WriteWorld): string[] {
  const ids = idsIn(w);
  for (const sessionId of ids) {
    const session = w.user.getSessionById(sessionId)!;
    const parts = editorParts((field) => sentinel(sessionId, field));
    const status = w.found.status ?? session.verification?.status ?? "not_run";
    const save = saveSessionEditsInputSchema.parse({
      sessionId,
      idempotencyKey: `person-${sessionId}`,
      baseVersion: session.writeRevision,
      ...parts,
      verification: { status, ...(parts.verification as object) },
    });
    expect(w.user.saveSessionEdits(save, "web").outcome).toBe("session_edits_saved");
  }
  return ids;
}

/** The record of the Session and its history, as they are stored. */
const recordAndHistory = (w: WriteWorld, sessionId: string): string =>
  JSON.stringify(
    [
      "SELECT * FROM sessions WHERE id = ?",
      "SELECT * FROM work_events WHERE session_id = ?",
      "SELECT * FROM session_verification_updates WHERE session_id = ?",
    ].map((sql) => w.user.databaseHandle.prepare(sql).all(sessionId)),
  );

/** The fields a receipt names as replaced: a list, or, of a batch, places by field. */
const replacedIn = ({ replaced }: Answered): string[] =>
  replaced === undefined ? [] : (replaced.items?.map(({ field }: Answered) => field) ?? Object.keys(replaced));

/** A receipt names the verification whole. */
const toldAs = ({ path }: EditorField) => (path.startsWith("verification.") ? "verification" : path);

/** What is wrong for the texts of the person after the write, and which fields it replaced. */
function lost(w: WriteWorld, ids: readonly string[], receipt: Answered) {
  const told = replacedIn(receipt);
  const wrong: string[] = [];
  const replaced = new Set<string>();
  for (const sessionId of ids) {
    const session = w.user.getSessionById(sessionId)!;
    const kept = recordAndHistory(w, sessionId);
    for (const field of EDITOR_FIELDS) {
      const text = sentinel(sessionId, field);
      if (!kept.includes(text)) wrong.push(`${field.path}: gone`);
      if (heldIn(session, field).includes(text)) continue;
      replaced.add(toldAs(field));
      if (!told.includes(toldAs(field))) wrong.push(`${field.path}: replaced and not told`);
    }
    const step = sentinel(sessionId, { path: "workSummary.nextSteps", list: true });
    const items = w.user.databaseHandle.prepare("SELECT status FROM outstanding_items WHERE text = ?").all(step);
    if (JSON.stringify(items) !== '[{"status":"pending"}]') wrong.push(`the step: ${JSON.stringify(items)}`);
  }
  wrong.push(...told.filter((field) => !replaced.has(field)).map((field) => `${field}: told and not replaced`));
  return { wrong, replaced: [...replaced].sort() };
}

const RECORD = ["summary", "title", "verification", ...SECTIONS.map((section) => `workSummary.${section}`)].sort();
/** The writes that replace a text the person wrote before them, and which. */
const REPLACES: Readonly<Record<string, readonly string[]>> = {
  "work_finalize_session that completes a start record": RECORD,
  "work_finalize_session of a record the person set back": RECORD,
  work_update_session_metadata: ["verification"],
  work_update_session_summary: ["summary"],
  work_update_session_title: ["title"],
  work_update_session_work_summary: ["workSummary.outcomes"],
  "work_update_session_work_summary of every section": RECORD.filter((field) => field.startsWith("workSummary.")),
  work_apply_metadata_backfill: ["verification"],
};

const worlds = new WriteWorlds();
afterAll(() => worlds.close());

describe("the text a person wrote, under every write of an Agent", () => {
  it("is tried in every field of the editor, by every write the server registers", () => {
    expect([...new Set(EDITOR_FIELDS.map(toldAs))].sort()).toEqual(RECORD);
    expect([...new Set(Object.keys(ENTRIES).map(operationOf))].sort()).toEqual(REGISTERED_WRITES);
  });

  it.each(Object.entries(ENTRIES))("%s", async (name, entry) => {
    const call = callOf(name);
    const first = worlds.open(entry);
    const ids = writeAsPerson(first);
    const { body } = await call(first, entry);
    expect(lost(first, ids, (body ?? {}) as Answered)).toEqual({ wrong: [], replaced: REPLACES[name] ?? [] });

    // The Agent first, then the person, then the same request once more.
    const second = worlds.open(entry);
    await call(second, entry);
    const all = writeAsPerson(second);
    expect(lost(second, all, {})).toEqual({ wrong: [], replaced: [] });
    const again = await call(second, entry);
    expect(lost(second, all, (again.body ?? {}) as Answered).wrong).toEqual([]);
  });
});
