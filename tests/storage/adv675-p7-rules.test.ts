// adv-675 part 7: one discriminating case per rule the red team (rt-675d) found no test for. Synthetic data only.
// Each case names the wrong implementation it turns red (ids of mutants7.py; the red team's ids in brackets).
import { describe, expect, it } from "vitest";
import {
  maskedRanges,
  redactAppendedText,
  redactNewText,
  redactNewValue,
} from "../../packages/storage/src/secret-redaction.js";
import { readUpdateLogEntry } from "../../packages/storage/src/session-text-writes.js";
import { fixture } from "../helpers/repro-fixture.js";

const PB = "[REDACTED:private_block]";
const NOTE = "<private>synthetic vault phrase tango-7741</private>";
const PEM = (inside: string) =>
  `-----BEGIN RSA PRIVATE KEY-----\nMIIEvQIBADANBg${inside}kqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7VJTUt9Us8cKj\n-----END RSA PRIVATE KEY-----`;
type Any = Record<string, any>;
type Block = { field?: string; start: number; end: number };

function seeded(name: string, status: "passed" | "in_progress" = "passed") {
  const f = fixture();
  const owner = f.project(name);
  const finalize = (extra: Any = {}, key = name) =>
    f.store.finalizeSession({
      projectRoot: owner.root,
      idempotencyKey: key,
      title: `Session ${name}`,
      summary: `${name} summary.`,
      completedAt: "2031-03-01T00:00:00.000Z",
      workSummary: { outcomes: ["Outcome"], scope: ["src"], decisions: [], verification: [], nextSteps: ["Next"] },
      changedFiles: ["src/a.ts"],
      verification: { status },
      ...extra,
    } as never) as Any;
  const first = finalize();
  const sessionId = first.session.id as string;
  const row = () => f.db.prepare("SELECT * FROM sessions WHERE id = ?").get(sessionId) as Any;
  const version = () => (f.store.getSessionById(sessionId) as Any).writeRevision as string;
  // Rule b: a replace that may store a tag as text names the revision it was made against, with no block if it hides none.
  const replace = (key: string, summary: string, blocks: Block[] = [], base?: string) =>
    f.store.updateSessionSummary({
      sessionId,
      idempotencyKey: key,
      mode: "replace",
      summary,
      privateSelection: { baseVersion: base ?? version(), blocks },
    } as never) as Any;
  const append = (key: string, summary: string, blocks?: Block[]) =>
    f.store.updateSessionSummary({
      sessionId,
      idempotencyKey: key,
      mode: "append",
      summary,
      ...(blocks ? { privateSelection: { baseVersion: version(), blocks } } : {}),
    } as never) as Any;
  return { f, owner, sessionId, finalize, row, version, replace, append };
}
const blockAt = (text: string, nth = 0, field?: string): Block => {
  let start = -1;
  for (let i = 0; i <= nth; i += 1) start = text.indexOf("<private>", start + 1);
  return { ...(field ? { field } : {}), start, end: text.indexOf("</private>", start) + "</private>".length };
};

describe("M-1: the warning counts the tags the write stored as text", () => {
  it("a field sent whole again with another literal block warns again, whatever the field held [M-1, A10]", () => {
    const s = seeded("m1");
    const first = s.replace("m1-a", "Note <private>old</private>.");
    expect(first.privateTagWarnings).toMatchObject({ fields: ["summary"], unclosed: 1, stray: 1 });
    const second = s.replace("m1-b", "Note <private>NEW-SECRET-pw</private>.");
    expect(s.row().summary).toBe("Note <private>NEW-SECRET-pw</private>.");
    expect(second.privateTagWarnings).toMatchObject({ fields: ["summary"], unclosed: 1, stray: 1 });
  });

  it("a list sent whole again warns for every tag stored as text; a selected block is not one of them", () => {
    const s = seeded("m1-list");
    const patch = (key: string, outcomes: string[], blocks: Block[] = []) =>
      s.f.store.updateSessionWorkSummary(
        {
          sessionId: s.sessionId,
          idempotencyKey: key,
          mode: "patch",
          workSummary: { outcomes },
          privateSelection: { baseVersion: s.version(), blocks },
        } as never,
        "web",
      ) as Any;
    patch("l-a", ["A <private>one</private>"]);
    const again = patch("l-b", ["B <private>two</private>"]);
    expect(again.privateTagWarnings).toMatchObject({ fields: ["workSummary.outcomes"], unclosed: 1, stray: 1 });
    const text = "C <private>three</private>\nD <private>four</private>";
    const picked = patch("l-c", text.split("\n"), [blockAt(text, 0, "workSummary.outcomes")]);
    expect(JSON.parse(s.row().work_summary_json).outcomes).toEqual([`C ${PB}`, "D <private>four</private>"]);
    expect(picked.privateTagWarnings).toMatchObject({ unclosed: 1, stray: 1 });
    // A section the write did not send holds what earlier writes stored: this write is not warned about it.
    const other = s.f.store.updateSessionWorkSummary(
      {
        sessionId: s.sessionId,
        idempotencyKey: "l-d",
        mode: "patch",
        workSummary: { scope: ["src"] },
      } as never,
      "web",
    ) as Any;
    expect(other.privateTagWarnings).toBeUndefined();
  });

  it("a tag another rule hid is not stored as text, so it is not counted [N3]", () => {
    const s = seeded("m1-hidden");
    const result = s.replace("h-a", `Key ${PEM("<private>q</private>")} tail`);
    expect(s.row().summary).not.toContain("<private>");
    expect(result.privateTagWarnings).toBeUndefined();
    // The same in a text written new: the opening tag lies in what the key rule hides.
    expect(redactNewText(`Key ${PEM("<private>")} tail`)).toMatchObject({ unclosed: 0, stray: 0 });
  });

  it("a replay answers with the warning the write earned [A11]", () => {
    const s = seeded("m1-replay");
    const read = s.version();
    const first = s.replace("r-a", "Note <private>kept as text</private>.", [], read);
    const replay = s.replace("r-a", "Note <private>kept as text</private>.", [], read);
    expect(replay.duplicate).toBe(true);
    expect(replay.privateTagWarnings).toEqual(first.privateTagWarnings);
    expect(first.privateTagWarnings).toBeDefined();
  });

  it("tags that pair with nothing in a new text are counted by kind [N6, N7]", () => {
    expect(redactNewText("a <private> b")).toMatchObject({ value: "a <private> b", unclosed: 1, stray: 0 });
    expect(redactNewText("a </private> b")).toMatchObject({ value: "a </private> b", unclosed: 0, stray: 1 });
    const s = seeded("n67");
    const tail = s.append("n-a", "closes nothing </private> here");
    expect(tail.privateTagWarnings).toMatchObject({ stray: 1 });
    const made = s.finalize({ summary: "left <private> open" }, "n67-new");
    expect(made.privateTagWarnings).toMatchObject({ unclosed: 1 });
  });
});

describe("M-7: what a write may hide, one case per edge", () => {
  it("in-place finalize: a selection made against an older revision is refused and nothing is stored [A5b]", () => {
    const s = seeded("a5b", "in_progress");
    const stale = s.version();
    s.f.store.updateSessionTitle({ sessionId: s.sessionId, title: "Another title" } as never);
    const before = s.row();
    const text = `Done. ${NOTE}`;
    const done = s.finalize({
      summary: text,
      verification: { status: "passed" },
      privateSelection: { baseVersion: stale, blocks: [blockAt(text, 0, "summary")] },
    });
    expect(done).toMatchObject({
      outcome: "private_selection_rejected",
      reason: "stale_version",
      currentVersion: s.version(),
    });
    expect(s.row()).toEqual(before);
  });

  it("append: a selected block that begins in the stored text is hidden [A9]", () => {
    const s = seeded("a9");
    s.replace("a9-0", "Kept <private>first half");
    const head = "Kept <private>first half\n\n";
    const sent = "second half</private> end";
    const result = s.append("a9-1", sent, [{ start: 5, end: head.length + sent.indexOf("</private>") + 10 }]);
    expect(result.outcome).toBe("summary_updated");
    expect(s.row().summary).toBe(`Kept ${PB} end`);
  });

  it("append: a block the field already held as text stays text [W1]", () => {
    const s = seeded("w1");
    s.replace("w1-0", `Kept ${NOTE}`);
    s.append("w1-1", "more");
    expect(s.row().summary).toBe(`Kept ${NOTE}\n\nmore`);
    expect(redactAppendedText(`Kept ${NOTE}\n\n`, "more").value).toBe(`Kept ${NOTE}\n\nmore`);
  });

  it("a string of a document sent whole hides no block without a selection [A1b]", () => {
    const s = seeded("a1b");
    const result = s.f.store.updateSessionVerification(
      s.sessionId,
      {
        status: "passed",
        summary: `Ran. ${NOTE}`,
      } as never,
      "agent",
    ) as Any;
    expect(JSON.parse(s.row().verification_json).summary).toBe(`Ran. ${NOTE}`);
    expect(result.privateTagWarnings).toMatchObject({ fields: ["verification.summary"], unclosed: 1, stray: 1 });
  });

  it("tags of two fields never pair: each field is its own text [A6]", () => {
    const made = redactNewValue({ outcomes: ["a <private>open"], scope: ["x</private> y"] });
    expect(made.value).toEqual({ outcomes: ["a <private>open"], scope: ["x</private> y"] });
    expect(made.tags).toEqual([
      { path: "outcomes[0]", unclosed: 1, stray: 0 },
      { path: "scope[0]", unclosed: 0, stray: 1 },
    ]);
  });

  it("only the selected block is read: a block after it stays text [W14]", () => {
    const s = seeded("w14");
    const text = "<private>a</private> mid <private>b</private>";
    s.replace("w14-a", text, [blockAt(text, 0)]);
    expect(s.row().summary).toBe(`${PB} mid <private>b</private>`);
    const two = seeded("w14b");
    two.replace("w14-b", text, [blockAt(text, 1)]);
    expect(two.row().summary).toBe(`<private>a</private> mid ${PB}`);
  });

  it("a string hides the same ranges inside a document as on its own, escapes and all [L1a]", () => {
    for (const text of [
      'say "hi"\tpassword=p4<private>x</private>ssw0rd tail',
      'q"\\\u0001 token=<private>a</private>bcdefgh12345678 "end"',
      '"" ?access_token= Shared<private>AccessSignature=,x</private> y',
    ]) {
      const alone = maskedRanges(text, [{ group: 1, start: 0, end: text.length }]).value;
      expect(redactNewValue({ note: text }).value).toEqual({ note: alone });
    }
    // A hit that runs over two strings is found in the JSON text, where an escape is two characters or six; the
    // range it hides in the second string is counted in that string's own characters.
    expect(redactNewValue({ a: "<private>x</private> https://u:", c: "\tpw@b.co" }).value).toEqual({
      a: "[REDACTED:private_block] https://u:",
      c: "[REDACTED:connection_string_password]@b.co",
    });
  });

  it("decision rows hold what the stored document holds after a patch [H4]", () => {
    const s = seeded("h4");
    const text = "Use plan B <private>because of X</private>";
    s.f.store.updateSessionWorkSummary(
      {
        sessionId: s.sessionId,
        idempotencyKey: "h4-a",
        mode: "patch",
        workSummary: { decisions: [text] },
        privateSelection: { baseVersion: s.version(), blocks: [blockAt(text, 0, "workSummary.decisions")] },
      } as never,
      "web",
    );
    const rows = s.f.db
      .prepare("SELECT text FROM session_decisions WHERE session_id = ? AND retired_at IS NULL ORDER BY position")
      .all(s.sessionId) as Any[];
    expect(rows.map((row) => row.text)).toEqual(JSON.parse(s.row().work_summary_json).decisions);
    // A later patch of another section masks the whole document again: the row follows an entry it did not send.
    s.f.db
      .prepare(
        "UPDATE sessions SET work_summary_json = json_set(work_summary_json, '$.decisions[0]', 'password=hunter2hunter2') WHERE id = ?",
      )
      .run(s.sessionId);
    s.f.db
      .prepare("UPDATE session_decisions SET text = 'password=hunter2hunter2' WHERE session_id = ?")
      .run(s.sessionId);
    s.f.store.updateSessionWorkSummary(
      {
        sessionId: s.sessionId,
        idempotencyKey: "h4-b",
        mode: "patch",
        workSummary: { outcomes: ["Other"] },
      } as never,
      "web",
    );
    const after = s.f.db
      .prepare("SELECT text FROM session_decisions WHERE session_id = ? AND retired_at IS NULL ORDER BY position")
      .all(s.sessionId) as Any[];
    expect(after.map((row) => row.text)).toEqual(JSON.parse(s.row().work_summary_json).decisions);
    expect(after[0]!.text).not.toContain("hunter2");
  });

  it("a summary log row keeps the print of its request and no text [H5a]", () => {
    const s = seeded("h5a");
    s.replace("h5a-a", "A replaced summary.");
    const log = s.f.db
      .prepare(
        "SELECT summary, previous_summary, resulting_summary FROM session_summary_updates WHERE idempotency_key = 'h5a-a'",
      )
      .get() as Any;
    expect([log.previous_summary, log.resulting_summary]).toEqual(["", ""]);
    expect(log.summary).not.toContain("replaced summary");
  });
});

describe("M-7: what makes two requests the same request", () => {
  it("the print is of the text as masked: a retry that differs only inside what was hidden is a replay [H5d]", () => {
    const s = seeded("h5d");
    const h5dVersion = s.version();
    const first = s.replace("h5d-a", "Key <private>first hidden value</private> kept.", [{ start: 4, end: 41 }]);
    expect(first.outcome).toBe("summary_updated");
    const stored = s.row().summary;
    expect(stored).toBe(`Key ${PB} kept.`);
    const log = () =>
      s.f.db.prepare("SELECT summary FROM session_summary_updates WHERE idempotency_key = 'h5d-a'").get() as Any;
    const entry = log().summary;
    // Nothing the log keeps is a function of the hidden text: the same request with other hidden text, same ranges,
    // made against the same version, has the same print.
    const again = s.f.store.updateSessionSummary({
      sessionId: s.sessionId,
      idempotencyKey: "h5d-a",
      mode: "replace",
      summary: "Key <private>other hidden value</private> kept.",
      privateSelection: { baseVersion: h5dVersion, blocks: [{ start: 4, end: 41 }] },
    } as never) as Any;
    expect([again.outcome, again.duplicate]).toEqual(["summary_updated", true]);
    expect(s.row().summary).toBe(stored);
    expect(log().summary).toBe(entry);
  });

  it("the selection is part of the print: the same text and blocks against another version is another request [A12]", () => {
    const s = seeded("a12");
    const text = `Pick ${NOTE} done.`;
    const first = s.replace("a12-a", text, [blockAt(text)]);
    expect(first.outcome).toBe("summary_updated");
    const stored = JSON.stringify(s.row());
    // The key is used. The same fields and ranges, made against the version the Session has now, is not that request.
    const other = s.replace("a12-a", text, [blockAt(text)]);
    expect(other.outcome).toBe("summary_update_idempotency_conflict");
    expect(JSON.stringify(s.row())).toBe(stored);
  });
});

describe("H-2: every save is made against the version its editor read", () => {
  const save = (s: ReturnType<typeof seeded>, input: Any) =>
    (s.f.store as Any).saveSessionEdits({ sessionId: s.sessionId, ...input }, "web") as Any;

  it("a tab that read before another save is refused whole, selection or none, and hidden text is not written back [H-2]", () => {
    const s = seeded("tabs");
    const text = `Tabs ${NOTE}`;
    s.replace("tabs-0", text);
    expect(s.row().summary).toBe(text);
    // Both tabs open on the same Session.
    const read = s.version();
    const first = save(s, {
      idempotencyKey: "tab-1",
      baseVersion: read,
      summary: text,
      privateBlocks: [blockAt(text, 0, "summary")],
    });
    expect(first.outcome).toBe("session_edits_saved");
    expect(s.row().summary).toBe(`Tabs ${PB}`);
    const stored = JSON.stringify(s.row());
    // The second tab still holds the clear text and sends it with no selection.
    const second = save(s, {
      idempotencyKey: "tab-2",
      baseVersion: read,
      summary: `${text} and more`,
      title: "Second",
    });
    expect(second.outcome).toBe("session_edits_stale");
    expect(second.currentVersion).toBe(s.version());
    expect(JSON.stringify(s.row())).toBe(stored);
    expect(JSON.stringify(s.row())).not.toContain("tango-7741");
    // Its key is still free: it reads again and saves what it means against the text held now.
    const again = save(s, { idempotencyKey: "tab-2", baseVersion: s.version(), title: "Second" });
    expect(again.outcome).toBe("session_edits_saved");
    expect(s.row().summary).toBe(`Tabs ${PB}`);
  });

  it("a write of any other entry ends the editor's version as well", () => {
    const s = seeded("tabs-other");
    const read = s.version();
    s.f.store.updateSessionTitle({ sessionId: s.sessionId, idempotencyKey: "o-1", title: "Renamed" } as never);
    const result = save(s, { idempotencyKey: "o-2", baseVersion: read, summary: "Mine." });
    expect(result.outcome).toBe("session_edits_stale");
    expect(s.row().summary).toBe("tabs-other summary.");
  });

  it("the save answers with the tags it stored as text", () => {
    const s = seeded("tabs-warn");
    const text = `A ${NOTE} B ${NOTE}`;
    const result = save(s, {
      idempotencyKey: "w-1",
      baseVersion: s.version(),
      summary: text,
      privateBlocks: [blockAt(text, 0, "summary")],
    });
    expect(result.outcome).toBe("session_edits_saved");
    expect(s.row().summary).toBe(`A ${PB} B ${NOTE}`);
    expect(result.privateTagWarnings.fields).toEqual(["summary"]);
  });
});

describe("H-1: a Session write of a text that needs hundreds of passes to settle", () => {
  it("is stored like any other, and its replay is a replay", () => {
    const s = seeded("limit");
    const long = `Deploy log: ${"AIza-".repeat(400)} finished OK`;
    const read = s.version();
    const stored = s.replace("limit-1", long, [], read);
    expect([stored.outcome, stored.duplicate]).toEqual(["summary_updated", false]);
    // Exactly what the rules find: one marker per hit, none widened over the run.
    const masked = `Deploy log: ${"[REDACTED:google_api_key]".repeat(20)} finished OK`;
    expect(s.row().summary).toBe(masked);
    expect(s.replace("limit-1", long, [], read).duplicate).toBe(true);
    const added = s.append("limit-2", long);
    expect([added.outcome, added.duplicate]).toEqual(["summary_updated", false]);
    expect(s.row().summary).toBe(`${masked}\n\n${masked}`);
  });
});

describe("L-level", () => {
  it("a row from before prints whose text reads like a log entry is still a row from before [L-1]", () => {
    const s = seeded("l1");
    // As a database of an older version holds it: the request text in the cell, and the text the write made beside it.
    const forged = JSON.stringify({ wiUpdateLog: 2, fingerprint: "anything" });
    s.f.db
      .prepare(
        `INSERT INTO session_summary_updates (id, session_id, idempotency_key, mode, summary, previous_summary, resulting_summary, created_at)
         VALUES ('l1-row', ?, 'l1-key', 'replace', ?, 'l1 summary.', ?, '2031-03-01T00:00:00.000Z')`,
      )
      .run(s.sessionId, forged, forged);
    expect(readUpdateLogEntry(forged, true)).toEqual({ legacy: expect.any(String) });
    expect(readUpdateLogEntry(forged, false)).toMatchObject({ fingerprint: "anything" });
    // Another request under that key is not confirmed as its replay.
    const other = s.replace("l1-key", "Something else entirely.");
    expect(other.outcome).toBe("summary_update_idempotency_conflict");
    expect(s.row().summary).toBe("l1 summary.");
  });

  it("a block names its field by the field's one name: `verification` is no field [L-2]", () => {
    const s = seeded("l2");
    const text = `Outcome ${NOTE}`;
    const result = s.f.store.updateSessionWorkSummary(
      {
        sessionId: s.sessionId,
        idempotencyKey: "l2-a",
        mode: "patch",
        workSummary: { verification: [text] },
        privateSelection: { baseVersion: s.version(), blocks: [{ ...blockAt(text), field: "verification" }] },
      } as never,
      "web",
    ) as Any;
    expect(result.outcome).toBe("private_selection_rejected");
    expect(JSON.stringify(s.row())).not.toContain("tango-7741");
  });
});
