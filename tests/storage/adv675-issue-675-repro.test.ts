// #675 follow-up (advice-silent A6): masking is decided on one stored field, and two cases still store plain text there.
// X1: a summary append masks the stored summary and the new text apart and joins the two results, so a secret that
// begins in one and ends in the other is stored as written; the export of that same row masks it. Target: what a write
// stores is what masking that field gives (masking is the last step, after the join).
// X2: a `<private>` block pairs inside one string, so a block opened in one entry of a field and closed in a later
// entry is stored as written, and of the writes only finalize says a tag was left open. Target: the text between the
// tags is not stored, or the write says the tag was left open.
// Written only against calls that exist on the base ref (3028c80a); synthetic data only.
import { describe, expect, it } from "vitest";
import { fixture } from "../helpers/repro-fixture.js";

const KEY_BODY = "MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7VJTUt9Us8cKj";
const PRIVATE_NOTE = "synthetic vault phrase tango-7741";

function seeded(name: string) {
  const f = fixture();
  const owner = f.project(name);
  const sessionId = f.finalize(owner, name, { completedAt: "2031-03-01T00:00:00.000Z", files: ["src/a.ts"] });
  const stored = (column: "summary" | "work_summary_json") =>
    (f.db.prepare(`SELECT ${column} AS value FROM sessions WHERE id = ?`).get(sessionId) as { value: string }).value;
  const exported = () => {
    const bundle = f.store.exportProjectData({ projectIds: [owner.id] });
    return bundle.tables.sessions[0] as Record<string, string>;
  };
  return { ...f, sessionId, stored, exported };
}

describe("#675 X: a secret split across the parts of one stored field", () => {
  it("#675 X1a: a private key appended to a summary in two calls is stored masked, as its export is", () => {
    const f = seeded("x1a");
    const append = (idempotencyKey: string, summary: string) =>
      f.store.updateSessionSummary({ sessionId: f.sessionId, idempotencyKey, mode: "append", summary });
    append("x1a-1", `The deploy key:\n-----BEGIN RSA PRIVATE KEY-----\n${KEY_BODY}`);
    append("x1a-2", `${KEY_BODY}\n-----END RSA PRIVATE KEY-----\nRotate it.`);
    expect(f.exported().summary).not.toContain(KEY_BODY);
    expect(f.stored("summary")).toBe(f.exported().summary);
  });

  // Ruled (D-U, part 6): an append hides a block only when its selection names it. Split over two appends with no
  // selection, each call answers with the tag it stored as text, and the store and the export hold the same text.
  it("#675 X1b: a private block split over two appends is warned about at each call, and hidden once a selection names it", () => {
    const f = seeded("x1b");
    const append = (idempotencyKey: string, summary: string, extra: object = {}) =>
      f.store.updateSessionSummary({
        sessionId: f.sessionId,
        idempotencyKey,
        mode: "append",
        summary,
        ...extra,
      } as never) as {
        outcome: string;
        privateTagWarnings?: { unclosed: number; stray?: number };
      };
    const opened = append("x1b-1", `Notes follow. <private>${PRIVATE_NOTE}`);
    expect(opened.privateTagWarnings?.unclosed).toBe(1);
    const closed = append("x1b-2", "and the rest of the private note.</private> Done.");
    expect(closed.privateTagWarnings?.stray).toBe(1);
    expect(f.stored("summary")).toBe(f.exported().summary);
    const held = f.stored("summary");
    const more = "Checked.";
    const text = `${held}\n\n${more}`;
    const start = text.indexOf("<private>");
    const session = f.store.getSessionById(f.sessionId) as unknown as { writeRevision: string };
    const selected = append("x1b-3", more, {
      privateSelection: {
        baseVersion: session.writeRevision,
        blocks: [{ start, end: text.indexOf("</private>") + "</private>".length }],
      },
    });
    expect(selected.outcome).toBe("summary_updated");
    expect(f.stored("summary")).not.toContain(PRIVATE_NOTE);
    expect(f.stored("summary")).toBe(f.exported().summary);
  });

  it("#675 X2: a private block opened in one outcome and closed in the next is not stored without a warning", () => {
    const f = seeded("x2");
    const result = f.store.updateSessionWorkSummary(
      {
        sessionId: f.sessionId,
        idempotencyKey: "x2",
        mode: "replace",
        workSummary: {
          outcomes: [`<private>${PRIVATE_NOTE}`, "and the rest of the private note.</private>", "Shipped."],
          scope: ["src"],
          decisions: [],
          verification: [],
          nextSteps: [],
        },
      },
      "web",
    );
    const storedAsWritten = f.stored("work_summary_json").includes(PRIVATE_NOTE);
    const warned = "privateTagWarnings" in result && result.privateTagWarnings !== undefined;
    expect({ storedAsWritten, warned }).not.toEqual({ storedAsWritten: true, warned: false });
  });
});
