// adv-675 part 6: the rulings of the external review, through the store's real entries. Synthetic data only.
// The file also runs on the part 5 prototype (ADV675_P5=1 picks its content-hash version), where it must be red.
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { redactDatabase } from "../../packages/storage/src/database-redaction.js";
import { fixture } from "../helpers/repro-fixture.js";

const PB = "[REDACTED:private_block]";
const NOTE = "<private>synthetic vault phrase tango-7741</private>";
const P5 = process.env.ADV675_P5 === "1";
const p5VersionOf: ((text: string) => string) | undefined = P5
  ? ((await import("../../packages/storage/src/session-record-service.js")) as Any).privateSelectionVersionOf
  : undefined;
type Block = { field?: string; start: number; end: number };
type Any = Record<string, any>;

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
  const version = (field: "summary" | "work_summary_json" = "summary") =>
    p5VersionOf ? p5VersionOf(String(row()[field] ?? "")) : (f.store.getSessionById(sessionId) as Any).writeRevision;
  const state = () => ({
    session: { ...row(), change_seq: undefined, walk_seq: undefined },
    revision: P5 ? undefined : version(),
    items: f.db.prepare("SELECT * FROM outstanding_items WHERE source_session_id = ? ORDER BY id").all(sessionId),
    decisions: f.db.prepare("SELECT * FROM session_decisions WHERE session_id = ? ORDER BY id").all(sessionId),
    events: f.db.prepare("SELECT COUNT(*) AS n FROM work_events WHERE session_id = ?").get(sessionId),
    summaryKeys: f.db
      .prepare("SELECT idempotency_key FROM session_summary_updates WHERE session_id = ? ORDER BY 1")
      .all(sessionId),
    workKeys: f.db
      .prepare("SELECT idempotency_key FROM session_work_summary_updates WHERE session_id = ? ORDER BY 1")
      .all(sessionId),
  });
  return { f, owner, sessionId, finalize, row, version, state };
}
const whole = (text: string, field?: string): Block => {
  const start = text.indexOf("<private>");
  return { ...(field ? { field } : {}), start, end: text.indexOf("</private>") + "</private>".length };
};

describe("1. the operation decides what a write may hide", () => {
  it("R1 is gone: a replace hides no block, new or old, and one that would store a tag as text names its version", () => {
    const s = seeded("r1");
    const text = `Replaced. ${NOTE}`;
    const before = s.row().summary;
    // Rule b: the field would still hold a tag as text, so the write must name the revision it was made against.
    const refused = s.f.store.updateSessionSummary({
      sessionId: s.sessionId,
      idempotencyKey: "r1-a",
      mode: "replace",
      summary: text,
    }) as Any;
    expect(refused).toMatchObject({ outcome: "private_selection_rejected", reason: "version_required" });
    expect(refused).not.toHaveProperty("currentVersion");
    expect(s.row().summary).toBe(before);
    const result = s.f.store.updateSessionSummary({
      sessionId: s.sessionId,
      idempotencyKey: "r1-a",
      mode: "replace",
      summary: text,
      privateSelection: { baseVersion: s.version(), blocks: [] },
    }) as Any;
    expect(result.outcome).toBe("summary_updated");
    expect(s.row().summary).toBe(text);
    expect(result.redactions.total).toBe(0);
    const work = s.f.store.updateSessionWorkSummary(
      {
        sessionId: s.sessionId,
        idempotencyKey: "r1-w",
        mode: "patch",
        workSummary: { outcomes: [`A ${NOTE}`] } as never,
        privateSelection: { baseVersion: s.version(), blocks: [] },
      },
      "web",
    ) as Any;
    expect(work.outcome).toBe("work_summary_updated");
    expect(s.row().work_summary_json).toContain(NOTE);
  });

  it("completing a start record in place is a whole-field update: no block without a selection, the block with one", () => {
    const s = seeded("fin", "in_progress");
    const text = `Done. ${NOTE}`;
    // Rule b: no version named, and the field would store a tag as text: refused, nothing stored.
    const bare = s.finalize({ summary: text, verification: { status: "passed" } });
    expect(bare).toMatchObject({ outcome: "private_selection_rejected", reason: "version_required" });
    expect(bare).not.toHaveProperty("currentVersion");
    const none = { baseVersion: s.version(), blocks: [] };
    const done = s.finalize({ summary: text, verification: { status: "passed" }, privateSelection: none });
    expect(done.outcome).toBe("finalized");
    expect(done.session.id).toBe(s.sessionId);
    expect(s.row().summary).toBe(text);
    // The same call again is a replay of that update: what is stored is what the update stored, not what a new
    // record would have stored (the block hidden), so it is neither refused nor written again.
    const state = JSON.stringify(s.state());
    const again = s.finalize({
      summary: text,
      verification: { status: "passed" },
      privateSelection: { baseVersion: "stale", blocks: [] },
    });
    expect(again).toMatchObject({ outcome: "finalized", duplicate: true });
    expect(JSON.stringify(s.state())).toBe(state);

    const t = seeded("fin2", "in_progress");
    const picked = t.finalize({
      summary: text,
      verification: { status: "passed" },
      privateSelection: { baseVersion: t.version(), blocks: [whole(text, "summary")] },
    });
    expect(picked.outcome).toBe("finalized");
    expect(t.row().summary).toBe(`Done. ${PB}`);
    // The same call again is the same operation: nothing changes and it is not refused for its old version.
    const replay = t.finalize({
      summary: text,
      verification: { status: "passed" },
      privateSelection: { baseVersion: "stale", blocks: [whole(text, "summary")] },
    });
    expect(replay).toMatchObject({ outcome: "finalized", duplicate: true });
    expect(t.row().summary).toBe(`Done. ${PB}`);
  });

  it("a new record hides its blocks; a list is one text (gaps included)", () => {
    const s = seeded("new");
    const made = s.finalize(
      {
        summary: `New. ${NOTE}`,
        verification: { status: "passed", summary: "ok", gaps: ["left <private>one", "two</private> right"] },
      },
      "new-2",
    );
    const stored = s.f.db
      .prepare("SELECT summary, verification_json FROM sessions WHERE id = ?")
      .get(made.session.id) as Any;
    expect(stored.summary).toBe(`New. ${PB}`);
    expect(JSON.parse(stored.verification_json).gaps.join("|")).not.toContain("one");
    expect(JSON.parse(stored.verification_json).gaps.join("|")).not.toContain("two");
  });

  it("metadata that sends no verification leaves the stored verification bytes and the count as they are", () => {
    const s = seeded("meta");
    const raw = JSON.stringify({ status: "passed", summary: `kept ${NOTE}`, gaps: [`gap ${NOTE}`] });
    s.f.db.prepare("UPDATE sessions SET verification_json = ? WHERE id = ?").run(raw, s.sessionId);
    const before = s.row();
    const result = s.f.store.updateSessionMetadata({
      sessionId: s.sessionId,
      changedFiles: ["src/b.ts"],
      changedFilesMode: "merge",
    } as never) as Any;
    expect(result.outcome).toBe("updated");
    expect(s.row().verification_json).toBe(raw);
    expect(s.row().redaction_count).toBe(before.redaction_count);
  });

  it("a field left out and the field named are one field: overlapping ranges are refused", () => {
    const s = seeded("ident");
    const text = `X ${NOTE} Y ${NOTE}`;
    const one = whole(text);
    const result = s.f.store.updateSessionSummary({
      sessionId: s.sessionId,
      idempotencyKey: "ident-a",
      mode: "replace",
      summary: text,
      privateSelection: { baseVersion: s.version(), blocks: [one, { field: "summary", ...one }] },
    } as never) as Any;
    expect(result.outcome).toBe("private_selection_rejected");
    expect(result.reason).toBe("not_a_block");
    expect(s.row().summary).toBe("ident summary.");
  });

  it("re-reads leave tags alone: export, import and db:redact, architecture and other diagrams and the Session", () => {
    const f = fixture({ onDisk: true });
    const owner = f.project("reread");
    const made = f.store.finalizeSession({
      projectRoot: owner.root,
      idempotencyKey: "reread",
      title: "T",
      summary: "S",
      diagrams: [
        {
          title: "Arch",
          kind: "architecture",
          formatVersion: 1,
          source: JSON.stringify({ version: 1, nodes: [{ id: "a", label: "A" }] }),
        },
        {
          title: "Flow",
          kind: "architecture",
          formatVersion: 1,
          source: JSON.stringify({ version: 1, nodes: [{ id: "b", label: "B" }] }),
        },
      ],
    } as never) as Any;
    expect(made.outcome).toBe("finalized");
    const token = ["ghp", "_", "Zq7Xw2Lm9Pn4Rt6Vb8Kc1Hd3Jf5Gs0Ty2Uaq"].join("");
    const arch = JSON.stringify({
      version: 1,
      nodes: [{ id: "a", label: `L ${NOTE}`, description: `D ${NOTE} ${token}` }],
      edges: [],
      groups: [],
      paths: [],
    });
    const flow = `graph TD; A["${NOTE}"]-->B`;
    // What an older version stored: tags it never read as blocks.
    f.db.prepare("UPDATE session_diagrams SET source = ? WHERE title = 'Arch'").run(arch);
    f.db.prepare("UPDATE session_diagrams SET kind = 'mermaid', source = ? WHERE title = 'Flow'").run(flow);
    f.db.prepare("UPDATE sessions SET summary = ? WHERE id = ?").run(`Old ${NOTE}`, made.session.id);
    const bundle = f.store.exportProjectData({ projectIds: [owner.id] });
    const exported = JSON.stringify(bundle);
    expect(exported.split("synthetic vault phrase tango-7741").length - 1).toBe(4);
    expect(exported).not.toContain(token);
    const target = fixture();
    const imported = target.store.importProjectData({ bundle, remap: [] } as never) as Any;
    expect(JSON.stringify(imported)).not.toContain("refused");
    const sources = (target.db.prepare("SELECT source FROM session_diagrams ORDER BY kind").all() as Any[])
      .map((r) => r.source)
      .join("|");
    expect(sources.split("tango-7741").length - 1).toBe(3);
    expect((target.db.prepare("SELECT summary FROM sessions").get() as Any).summary).toBe(`Old ${NOTE}`);
    const databasePath = (f.db.prepare("PRAGMA database_list").all() as Any[])[0]!.file as string;
    f.store.close();
    (f.store as Any).close = () => undefined;
    const result = redactDatabase({
      databasePath,
      apply: true,
      backup: { directory: join(dirname(databasePath), "backups") },
    });
    expect(result.redactions.total).toBe(1);
    const after = new DatabaseSync(databasePath);
    const kept = (after.prepare("SELECT source FROM session_diagrams ORDER BY kind").all() as Any[])
      .map((r) => r.source)
      .join("|");
    const summary = (after.prepare("SELECT summary FROM sessions").get() as Any).summary;
    after.close();
    expect(kept.split("tango-7741").length - 1).toBe(3);
    expect(kept).not.toContain(token);
    expect(summary).toBe(`Old ${NOTE}`);
  });
});

describe("2. one save, one outcome", () => {
  // Part 7: every save names the version its editor read; the blocks it chose ride beside it.
  const save = (s: ReturnType<typeof seeded>, { privateSelection, ...input }: Any) =>
    (s.f.store as Any).saveSessionEdits(
      {
        sessionId: s.sessionId,
        baseVersion: privateSelection?.baseVersion ?? s.version(),
        ...(privateSelection ? { privateBlocks: privateSelection.blocks } : {}),
        ...input,
      },
      "web",
    ) as Any;

  it("a refused field leaves the Session, its items, decisions, events, revision and keys as they were", () => {
    const s = seeded("atomic");
    const before = JSON.stringify(s.state());
    const summary = `S ${NOTE}`;
    const result = save(s, {
      idempotencyKey: "atomic-1",
      title: "A new title",
      summary,
      workSummary: { outcomes: ["Changed"], nextSteps: ["Another"], decisions: ["Decide <private>x</private>"] },
      verification: { status: "failed", summary: "v" },
      // The last range is not a block of the text its field would hold.
      privateSelection: {
        baseVersion: s.version(),
        blocks: [whole(summary, "summary"), { field: "workSummary.outcomes", start: 0, end: 4 }],
      },
    });
    expect(result.outcome).toBe("private_selection_rejected");
    expect(JSON.stringify(s.state())).toBe(before);
    // The key is still free.
    const ok = save(s, { idempotencyKey: "atomic-1", title: "A new title" });
    expect(ok.outcome).toBe("session_edits_saved");
  });

  it("all four parts land together, and the same save again is a replay with the counts of the first", () => {
    const s = seeded("all");
    const summary = `S ${NOTE}`;
    const input = {
      idempotencyKey: "all-1",
      title: "T2",
      summary,
      workSummary: { outcomes: [`O ${NOTE}`] },
      verification: { status: "failed", summary: `V ${NOTE}` },
      privateSelection: {
        baseVersion: s.version(),
        blocks: [whole(summary, "summary"), whole(`V ${NOTE}`, "verification.summary")],
      },
    };
    const first = save(s, input);
    expect(first.outcome).toBe("session_edits_saved");
    expect(first.redactions.total).toBe(2);
    expect(s.row().summary).toBe(`S ${PB}`);
    expect(s.row().title).toBe("T2");
    expect(s.row().work_summary_json).toContain(NOTE);
    expect(JSON.parse(s.row().verification_json).summary).toBe(`V ${PB}`);
    const state = JSON.stringify(s.state());
    const again = save(s, input);
    expect(again.outcome).toBe("session_edits_saved");
    expect(again.duplicate).toBe(true);
    expect(again.redactions.total).toBe(2);
    expect(JSON.stringify(s.state())).toBe(state);
    const other = save(s, { ...input, title: "T3" });
    expect(other.outcome).toBe("session_edits_idempotency_conflict");
    expect(JSON.stringify(s.state())).toBe(state);
  });

  it("A to B to A: a selection made against the first A is refused", () => {
    const s = seeded("aba");
    const base = s.version();
    const a = s.row().summary as string;
    s.f.store.updateSessionSummary({ sessionId: s.sessionId, idempotencyKey: "aba-1", mode: "replace", summary: "B." });
    s.f.store.updateSessionSummary({ sessionId: s.sessionId, idempotencyKey: "aba-2", mode: "replace", summary: a });
    expect(s.row().summary).toBe(a);
    const text = `${a} ${NOTE}`;
    const result = s.f.store.updateSessionSummary({
      sessionId: s.sessionId,
      idempotencyKey: "aba-3",
      mode: "replace",
      summary: text,
      privateSelection: { baseVersion: base, blocks: [whole(text)] },
    } as never) as Any;
    expect(result.outcome).toBe("private_selection_rejected");
    expect(result.reason).toBe("stale_version");
    expect(s.row().summary).toBe(a);
  });

  it("a write of another field ends the selection too", () => {
    const s = seeded("other");
    const base = s.version();
    s.f.store.updateSessionTitle({ sessionId: s.sessionId, idempotencyKey: "other-1", title: "Renamed" } as never);
    const text = `Z ${NOTE}`;
    const result = s.f.store.updateSessionSummary({
      sessionId: s.sessionId,
      idempotencyKey: "other-2",
      mode: "replace",
      summary: text,
      privateSelection: { baseVersion: base, blocks: [whole(text)] },
    } as never) as Any;
    expect(result.outcome).toBe("private_selection_rejected");
  });
});

describe("4. a replay is the same operation", () => {
  it("the same text under another selection is another operation; a replay answers with the first counts", () => {
    const s = seeded("replay");
    const text = `R ${NOTE}`;
    const base = s.version();
    const first = s.f.store.updateSessionSummary({
      sessionId: s.sessionId,
      idempotencyKey: "replay-1",
      mode: "replace",
      summary: text,
      privateSelection: { baseVersion: base, blocks: [whole(text)] },
    } as never) as Any;
    expect(first.redactions.total).toBe(1);
    const again = s.f.store.updateSessionSummary({
      sessionId: s.sessionId,
      idempotencyKey: "replay-1",
      mode: "replace",
      summary: text,
      privateSelection: { baseVersion: base, blocks: [whole(text)] },
    } as never) as Any;
    expect(again.outcome).toBe("summary_updated");
    expect(again.duplicate).toBe(true);
    expect(again.redactions.total).toBe(1);
    const bare = s.f.store.updateSessionSummary({
      sessionId: s.sessionId,
      idempotencyKey: "replay-1",
      mode: "replace",
      summary: text,
    } as never) as Any;
    expect(bare.outcome).toBe("summary_update_idempotency_conflict");
    const appended = s.f.store.updateSessionSummary({
      sessionId: s.sessionId,
      idempotencyKey: "replay-1",
      mode: "append",
      summary: text,
    } as never) as Any;
    expect(appended.outcome).toBe("summary_update_idempotency_conflict");
    expect(s.row().summary).toBe(`R ${PB}`);
  });
});
