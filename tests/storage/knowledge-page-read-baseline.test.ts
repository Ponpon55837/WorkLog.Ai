import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  KnowledgePageContextResult,
  KnowledgePageRecord,
  KnowledgePageSection,
} from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";

// #697: a section's baseline is the evidence time of the read its current content was written from. A section an
// Agent save writes gets `C′ = min(readAt, now)`, with `readAt` the time its read started (in the reviewToken); a
// section the save leaves alone, and every section of a save without a token (no read behind it), keeps `C′ = C`. It is
// not a position that only moves forward, so there is no `max`. A Web edit is the user's own check and keeps the save
// time. A cited source needs review when it changed at or after the baseline (`≥`).
// TODO(#659 Phase 2, P2-l): the read time becomes the read's content-change revision bound; these cases carry over.

const SLUG = "architecture";
const stores: WorkIntelligenceStore[] = [];
const tempDirs: string[] = [];

afterEach(() => {
  vi.useRealTimers();
  for (const store of stores.splice(0)) store.close();
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function decodeToken(token: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(token.slice("kpr3.".length), "base64url").toString("utf8")) as Record<string, unknown>;
}

function encodeToken(payload: Record<string, unknown>, prefix = "kpr3."): string {
  return `${prefix}${Buffer.from(JSON.stringify(payload), "utf8").toString("base64url")}`;
}

function tokenOf(result: KnowledgePageContextResult): string {
  if (result.outcome !== "knowledge_page_context") throw new Error(`Expected a page read, got ${result.outcome}.`);
  return result.reviewToken;
}

/**
 * A written page with two sections, "Hive A" citing `first` and "Hive B" citing `second`, saved from a read. The clock
 * is frozen and moves only by `step` (1 ms), so each case states which writes share a millisecond.
 */
function setup() {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2030, 0, 1));
  const root = mkdtempSync(join(tmpdir(), "wi-read-baseline-"));
  tempDirs.push(root);
  const projectRoot = join(root, "apiary");
  mkdirSync(projectRoot);
  const databasePath = join(root, "work.db");
  const store = new WorkIntelligenceStore(databasePath);
  stores.push(store);
  store.updateProject(store.addProject("Apiary", projectRoot).id, { status: "tracked" });
  const db = (store as unknown as { db: DatabaseSync }).db;
  const step = () => vi.advanceTimersByTime(1);
  let edits = 0;
  const finalize = (key: string) => {
    step();
    const result = store.finalizeSession({
      projectRoot,
      idempotencyKey: key,
      title: `Session ${key}`,
      summary: `${key} summary.`,
      workSummary: { outcomes: [`${key} outcome`], scope: [], decisions: [], verification: [], nextSteps: [] },
      changedFiles: [],
      verification: { status: "passed" },
    });
    if (result.outcome !== "finalized") throw new Error("Expected finalize");
    return result.session.id;
  };
  /** Corrects a Session's summary in the current millisecond. */
  const correctNow = (sessionId: string, on: WorkIntelligenceStore = store) => {
    edits += 1;
    const result = on.updateSessionSummary({
      sessionId,
      idempotencyKey: `correction-${edits}`,
      summary: `Corrected summary ${edits}.`,
    });
    if (result.outcome !== "summary_updated") throw new Error(`Expected a correction, got ${result.outcome}.`);
  };
  const correct = (sessionId: string) => {
    step();
    correctNow(sessionId);
  };
  const readNow = (extra: { reviewOnly?: boolean; headings?: string[] } = {}) =>
    store.getKnowledgePageContext({ projectRoot, slug: SLUG, ...extra });
  const read = (extra: { reviewOnly?: boolean; headings?: string[] } = {}) => {
    step();
    return readNow(extra);
  };
  const sections = (first: string, second: string, label = "v"): KnowledgePageSection[] => [
    { heading: "Hive A", content: `Frames face south (${label}).`, sourceSessionIds: [first] },
    { heading: "Hive B", content: `Supers go on in May (${label}).`, sourceSessionIds: [second] },
  ];
  const save = (
    key: string,
    input: { sections?: KnowledgePageSection[]; upsertSections?: KnowledgePageSection[] },
    reviewToken?: string,
  ) => {
    step();
    return store.saveKnowledgePage({
      projectRoot,
      slug: SLUG,
      idempotencyKey: key,
      ...(input.sections ? { sections: input.sections } : {}),
      ...(input.upsertSections ? { upsertSections: input.upsertSections } : {}),
      ...(reviewToken !== undefined ? { reviewToken } : {}),
    });
  };
  const page = (): KnowledgePageRecord => {
    const listed = store.listKnowledgePages({ projectRoot });
    if (listed.outcome !== "knowledge_pages") throw new Error("Expected pages.");
    return listed.items.find((item) => item.slug === SLUG)!;
  };
  const flagged = () =>
    Object.fromEntries(
      (page().reviewSections ?? []).map((section) => [
        section.heading,
        section.sources.flatMap((source) => source.reasons),
      ]),
    );
  /**
   * Runs `read` with `action` done by a second connection (another process's store on the same file) just before the
   * read prepares its first statement containing `marker`, so the write commits while the read runs.
   */
  const duringRead = (
    marker: string,
    read: () => KnowledgePageContextResult,
    action: (other: WorkIntelligenceStore) => void,
  ) => {
    const other = new WorkIntelligenceStore(databasePath);
    stores.push(other);
    const prepare = db.prepare.bind(db);
    let armed = true;
    db.prepare = ((sql: string) => {
      if (armed && sql.includes(marker)) {
        armed = false;
        action(other);
      }
      return prepare(sql);
    }) as typeof db.prepare;
    try {
      return tokenOf(read());
    } finally {
      db.prepare = prepare;
      expect(armed).toBe(false);
    }
  };
  /** Each section's stored baseline: its own `sourcedThrough`, else the page's `sourced_through`. */
  const baselines = () => {
    const row = db.prepare("SELECT sections_json, sourced_through FROM knowledge_pages WHERE slug = ?").get(SLUG) as {
      sections_json: string;
      sourced_through: string | null;
    };
    return Object.fromEntries(
      (JSON.parse(row.sections_json) as Array<{ heading: string; sourcedThrough?: string | null }>).map((section) => [
        section.heading,
        "sourcedThrough" in section ? section.sourcedThrough : row.sourced_through,
      ]),
    );
  };

  const first = finalize("first");
  const second = finalize("second");
  store.requestKnowledgePageUpdate({ projectRoot, slug: SLUG });
  const written = save("v1", { sections: sections(first, second) }, tokenOf(read()));
  if (written.outcome !== "knowledge_page_saved") throw new Error(`Expected the first save, got ${written.outcome}.`);
  expect(flagged()).toEqual({});
  return {
    store,
    db,
    databasePath,
    projectRoot,
    step,
    duringRead,
    finalize,
    correct,
    correctNow,
    read,
    readNow,
    sections,
    save,
    page,
    flagged,
    baselines,
    first,
    second,
  };
}

describe("a section's baseline is bounded by the read behind the save (#697)", () => {
  it("case 1: a source corrected between the read and a full save still needs review", () => {
    const { read, correct, save, sections, flagged, first, second } = setup();
    const token = tokenOf(read());
    correct(first);
    expect(save("v2", { sections: sections(first, second, "rewritten") }, token)).toMatchObject({
      outcome: "knowledge_page_saved",
      page: { version: 2 },
    });
    expect(flagged()).toEqual({ "Hive A": ["source_updated_after_save"] });
  });

  it("case 2: with upsertSections the updated section still needs review and the other keeps its baseline", () => {
    const { read, correct, save, sections, flagged, baselines, first, second } = setup();
    const token = tokenOf(read());
    correct(first);
    correct(second);
    const before = baselines();
    expect(save("v2", { upsertSections: [sections(first, second, "rewritten")[0]!] }, token)).toMatchObject({
      outcome: "knowledge_page_saved",
      page: { version: 2 },
    });
    expect(flagged()).toEqual({
      "Hive A": ["source_updated_after_save"],
      "Hive B": ["source_updated_after_save"],
    });
    expect(baselines()["Hive B"]).toBe(before["Hive B"]);
    expect(baselines()["Hive A"]).toBe(String(decodeToken(token).t));
  });

  it("case 3: a source corrected before the read, which delivers it, is cleared by the save", () => {
    const { read, correct, save, sections, flagged, first, second } = setup();
    correct(first);
    expect(flagged()).toEqual({ "Hive A": ["source_updated_after_save"] });
    const context = read();
    if (context.outcome !== "knowledge_page_context" || !("mode" in context)) throw new Error("Expected a read.");
    expect(context.sessions.map((session) => [session.id, "reasons" in session ? session.reasons : []])).toEqual([
      [first, ["source_changed"]],
    ]);
    expect(save("v2", { sections: sections(first, second, "rechecked") }, context.reviewToken)).toMatchObject({
      outcome: "knowledge_page_saved",
    });
    expect(flagged()).toEqual({});
  });

  it("case 4: a correction committed by another connection while the read runs still needs review", () => {
    const { db, duringRead, step, read, correctNow, save, sections, flagged, first, second } = setup();
    // The read has read the cited sources (stale); before its next statement another connection commits a correction
    // a millisecond later, and the clock moves on before the read finishes.
    const token = duringRead("FROM void_audit", read, (other) => {
      step();
      correctNow(first, other);
      step();
    });
    // The correction came after the read started and before the save.
    const corrected = db.prepare("SELECT content_updated_at FROM sessions WHERE id = ?").get(first) as {
      content_updated_at: string;
    };
    expect(corrected.content_updated_at > String(decodeToken(token).t)).toBe(true);
    expect(save("v2", { sections: sections(first, second, "rewritten") }, token)).toMatchObject({
      outcome: "knowledge_page_saved",
    });
    expect(flagged()).toEqual({ "Hive A": ["source_updated_after_save"] });
  });

  it("sets the read time even below a later baseline a write committed during the read set (no max)", () => {
    const { duringRead, step, read, correctNow, save, sections, flagged, baselines, page, first, second } = setup();
    // After the read starts and before it reads the page, another connection corrects a source and then a Web edit
    // (the user's check) saves the page with a later baseline; the read sees both.
    const token = duringRead("FROM knowledge_pages WHERE project_id", read, (other) => {
      step();
      correctNow(first, other);
      step();
      const edited = other.updateKnowledgePage({ pageId: page().id, sections: sections(first, second, "web") });
      if (edited.outcome !== "knowledge_page_updated") throw new Error(`Expected a Web edit, got ${edited.outcome}.`);
      step();
    });
    expect(decodeToken(token).v).toBe(2);
    expect(flagged()).toEqual({});
    expect(save("v3", { sections: sections(first, second, "agent") }, token)).toMatchObject({
      outcome: "knowledge_page_saved",
      page: { version: 3 },
    });
    // The written sections hold the evidence time of this read, not the Web edit's later one: a baseline is the read
    // the content was written from, not a forward-only position. The read started before the correction, so the
    // section is flagged once more (the accepted cost of dropping max, which hid case 5b) ...
    const readAt = String(decodeToken(token).t);
    expect(baselines()).toEqual({ "Hive A": readAt, "Hive B": readAt });
    expect(flagged()).toEqual({ "Hive A": ["source_updated_after_save"] });
    // ... and a re-read clears it.
    expect(save("v4", { sections: sections(first, second, "rechecked") }, tokenOf(read()))).toMatchObject({
      outcome: "knowledge_page_saved",
      page: { version: 4 },
    });
    expect(flagged()).toEqual({});
  });

  it("case 5b: a retry of an older read keeps that read's baseline, not the one a newer read saved", () => {
    const { read, correct, save, sections, flagged, baselines, first, second } = setup();
    // L reads, the source is corrected, R reads (and sees the correction), R saves, then L's save conflicts and is
    // retried. L's content comes from before the correction, so it must stay flagged.
    const left = tokenOf(read());
    correct(first);
    const right = tokenOf(read());
    expect(save("right", { sections: sections(first, second, "right") }, right)).toMatchObject({
      outcome: "knowledge_page_saved",
      page: { version: 2 },
    });
    expect(flagged()).toEqual({});
    const conflict = save("left", { sections: sections(first, second, "left") }, left);
    if (conflict.outcome !== "version_conflict" || !conflict.reviewToken) throw new Error("Expected a retry token.");
    expect(save("left-retry", { sections: sections(first, second, "left") }, conflict.reviewToken)).toMatchObject({
      outcome: "knowledge_page_saved",
      page: { version: 3 },
    });
    const leftReadAt = String(decodeToken(left).t);
    expect(baselines()).toEqual({ "Hive A": leftReadAt, "Hive B": leftReadAt });
    expect(flagged()).toEqual({ "Hive A": ["source_updated_after_save"] });
  });

  it("case 5: a save with the version_conflict retry token keeps the original read time", () => {
    const { read, correct, save, sections, flagged, first, second } = setup();
    const left = tokenOf(read());
    const right = tokenOf(read());
    expect(save("right", { sections: sections(first, second, "right") }, right)).toMatchObject({
      outcome: "knowledge_page_saved",
      page: { version: 2 },
    });
    correct(first);
    const conflict = save("left", { sections: sections(first, second, "left") }, left);
    if (conflict.outcome !== "version_conflict" || !conflict.reviewToken) throw new Error("Expected a retry token.");
    // The retry reads nothing, so it vouches for no more than the read it replaces.
    expect(decodeToken(conflict.reviewToken).t).toBe(decodeToken(left).t);
    expect(save("left-retry", { sections: sections(first, second, "left") }, conflict.reviewToken)).toMatchObject({
      outcome: "knowledge_page_saved",
      page: { version: 3 },
    });
    expect(flagged()).toEqual({ "Hive A": ["source_updated_after_save"] });
  });

  it("case 6: a focused read by headings, a correction, then a section update still needs review", () => {
    const { read, correct, save, sections, flagged, first, second } = setup();
    const context = read({ headings: ["Hive A"] });
    if (context.outcome !== "knowledge_page_context" || !("focused" in context)) throw new Error("Expected focus.");
    correct(first);
    expect(save("v2", { upsertSections: [sections(first, second, "focused")[0]!] }, context.reviewToken)).toMatchObject(
      {
        outcome: "knowledge_page_saved",
      },
    );
    expect(flagged()).toEqual({ "Hive A": ["source_updated_after_save"] });
  });

  it("case 7: a token without a read time (1.7's prefix, or the new one) is refused and writes nothing", () => {
    const { read, save, sections, page, first, second } = setup();
    const { t: _readAt, ...payload } = decodeToken(tokenOf(read()));
    for (const token of [encodeToken(payload, "kpr1."), encodeToken(payload)]) {
      for (const input of [
        { sections: sections(first, second, "old") },
        { upsertSections: [sections(first, second, "old")[0]!] },
      ]) {
        expect(save(`old-${token.length}-${"sections" in input}`, input, token)).toEqual({
          outcome: "invalid_review_token",
          code: "not_this_page",
          reason: expect.any(String),
        });
      }
    }
    expect(page().version).toBe(1);
  });

  it("bounds a token time later than now by the save time", () => {
    const { read, correct, save, sections, flagged, baselines, page, first, second } = setup();
    const token = encodeToken({ ...decodeToken(tokenOf(read())), t: "2099-01-01T00:00:00.000Z" });
    expect(save("v2", { sections: sections(first, second, "future") }, token)).toMatchObject({
      outcome: "knowledge_page_saved",
    });
    const saved = page().sourcedThrough!;
    expect(baselines()).toEqual({ "Hive A": saved, "Hive B": saved });
    correct(first);
    expect(flagged()).toEqual({ "Hive A": ["source_updated_after_save"] });
  });

  it("case 8: a save without a token keeps each section's baseline; a new section's is unknown", () => {
    const { store, projectRoot, correct, save, flagged, baselines, page, first, second } = setup();
    const before = baselines();
    const pageTime = page().sourcedThrough!;
    correct(first);
    const saved = save("unread", {
      sections: [
        { heading: "Hive A", content: "Frames face south (unread).", sourceSessionIds: [first] },
        { heading: "Hive C", content: "A new section.", sourceSessionIds: [second] },
      ],
    });
    expect(saved).toMatchObject({ outcome: "knowledge_page_saved", warnings: [expect.any(String)] });
    // Hive C was never written from a read; the page's sourced_through is a save time, not evidence for it.
    expect(flagged()).toEqual({ "Hive A": ["source_updated_after_save"], "Hive C": ["source_state_unknown"] });
    expect(baselines()).toEqual({ "Hive A": before["Hive A"], "Hive C": null });
    expect(page().sourcedThrough! > pageTime).toBe(true);

    // A page never written has no baseline: its sources are unknown until a save from a read.
    store.requestKnowledgePageUpdate({ projectRoot, slug: "pitfalls" });
    store.saveKnowledgePage({
      projectRoot,
      slug: "pitfalls",
      idempotencyKey: "pitfalls-unread",
      sections: [{ heading: "Swarms", content: "Check queen cells.", sourceSessionIds: [first] }],
    });
    const listed = store.listKnowledgePages({ projectRoot });
    if (listed.outcome !== "knowledge_pages") throw new Error("Expected pages.");
    expect(listed.items.find((item) => item.slug === "pitfalls")?.reviewSections).toEqual([
      { heading: "Swarms", sources: [expect.objectContaining({ reasons: ["source_state_unknown"] })] },
    ]);
  });

  it("case 9: a source voided and restored after the read still needs review", () => {
    const { store, step, read, save, sections, flagged, first, second } = setup();
    const token = tokenOf(read());
    step();
    store.setSessionVoid({ sessionId: first, voided: true, reason: "Recorded by mistake." });
    step();
    store.setSessionVoid({ sessionId: first, voided: false });
    expect(save("v2", { sections: sections(first, second, "rewritten") }, token)).toMatchObject({
      outcome: "knowledge_page_saved",
    });
    // Voiding writes the content time too; the void and restore events are compared with the same baseline.
    expect(flagged()).toEqual({
      "Hive A": ["source_updated_after_save", "source_voided_after_save", "source_restored_after_save"],
    });
  });

  it("case 10: a correction in the read's own millisecond still needs review", () => {
    const { step, readNow, correctNow, save, sections, flagged, first, second } = setup();
    step();
    const token = tokenOf(readNow());
    correctNow(first);
    expect(save("v2", { sections: sections(first, second, "rewritten") }, token)).toMatchObject({
      outcome: "knowledge_page_saved",
    });
    expect(flagged()).toEqual({ "Hive A": ["source_updated_after_save"] });
    // Over-reporting costs one more read: a read in a later millisecond clears it.
    step();
    expect(save("v3", { sections: sections(first, second, "rechecked") }, tokenOf(readNow()))).toMatchObject({
      outcome: "knowledge_page_saved",
    });
    expect(flagged()).toEqual({});
  });

  it("case 10: a void and restore in the read's own millisecond are compared with the same rule", () => {
    const { store, step, readNow, save, sections, flagged, first, second } = setup();
    step();
    const token = tokenOf(readNow());
    store.setSessionVoid({ sessionId: first, voided: true, reason: "Recorded by mistake." });
    store.setSessionVoid({ sessionId: first, voided: false });
    expect(save("v2", { sections: sections(first, second, "rewritten") }, token)).toMatchObject({
      outcome: "knowledge_page_saved",
    });
    expect(flagged()).toEqual({
      "Hive A": ["source_updated_after_save", "source_voided_after_save", "source_restored_after_save"],
    });
  });

  it("keeps the save time for a Web edit, the user's own check", () => {
    const { store, read, correct, step, flagged, baselines, page, first, second, sections } = setup();
    tokenOf(read());
    correct(first);
    step();
    const edited = store.updateKnowledgePage({
      pageId: page().id,
      sections: sections(first, second, "web"),
      baseVersion: 1,
    });
    expect(edited).toMatchObject({ outcome: "knowledge_page_updated", page: { version: 2, lastAuthor: "web" } });
    const saved = page().sourcedThrough!;
    expect(baselines()).toEqual({ "Hive A": saved, "Hive B": saved });
    expect(flagged()).toEqual({});
    correct(first);
    expect(flagged()).toEqual({ "Hive A": ["source_updated_after_save"] });
  });

  it("leaves sourced_through's other reader alone: a token save writes the coverage, so the list counts from it", () => {
    const { db, read, correct, save, sections, page, finalize, first, second } = setup();
    const token = tokenOf(read());
    correct(first);
    const later = finalize("later");
    expect(save("v2", { sections: sections(first, second, "rewritten") }, token)).toMatchObject({
      outcome: "knowledge_page_saved",
    });
    const row = db
      .prepare("SELECT covered_through_completed_at, sourced_through, updated_at FROM knowledge_pages WHERE slug = ?")
      .get(SLUG) as { covered_through_completed_at: string | null; sourced_through: string; updated_at: string };
    // The page's own time stays the save time (what the page list shows); sections carry the read-bound baselines.
    expect(row.sourced_through).toBe(row.updated_at);
    expect(page().sourcedThrough).toBe(row.updated_at);
    // Coverage is written, so `sessionCoverage` never falls back to sourced_through; the Session finished after the
    // read is still new.
    expect(row.covered_through_completed_at).not.toBeNull();
    expect(page()).toMatchObject({ newSessionCount: 1, status: "has_new_data" });
    expect(later).toBeTruthy();
  });
});

// A save without a token brings no new evidence, so a section's baseline only stays or becomes unknown: it keeps the
// baseline of the first stored section with its heading when it cites no source that section did not, else unknown.
describe("a save without a token never borrows a newer baseline (#697)", () => {
  it("makes a renamed section unknown, even with the same content, and leaves the other section alone", () => {
    const { read, correct, save, flagged, baselines, first, second } = setup();
    correct(first);
    const hiveB = { heading: "Hive B", content: "Supers go on in May (edited).", sourceSessionIds: [second] };
    expect(
      save("v2", {
        sections: [{ heading: "Hive A", content: "Frames face south.", sourceSessionIds: [first] }, hiveB],
      }),
    ).toMatchObject({ outcome: "knowledge_page_saved" });
    expect(flagged()).toEqual({ "Hive A": ["source_updated_after_save"] });
    const before = baselines();

    const renamed = { heading: "Hive A (renamed)", content: "Frames face south.", sourceSessionIds: [first] };
    expect(save("v3", { sections: [renamed, hiveB] })).toMatchObject({ outcome: "knowledge_page_saved" });
    expect(flagged()).toEqual({ "Hive A (renamed)": ["source_state_unknown"] });
    expect(baselines()).toEqual({ "Hive A (renamed)": null, "Hive B": before["Hive B"] });

    // A save from a read is new evidence: it clears the unknown state.
    expect(save("v4", { sections: [renamed, hiveB] }, tokenOf(read()))).toMatchObject({
      outcome: "knowledge_page_saved",
    });
    expect(flagged()).toEqual({});
  });

  it("makes a section unknown when a citation moves under another existing heading", () => {
    const { read, correct, save, flagged, baselines, first, second } = setup();
    correct(first);
    const focused = tokenOf(read({ headings: ["Hive B"] }));
    expect(
      save(
        "v2",
        { upsertSections: [{ heading: "Hive B", content: "Supers go on in May (v2).", sourceSessionIds: [second] }] },
        focused,
      ),
    ).toMatchObject({ outcome: "knowledge_page_saved" });
    expect(flagged()).toEqual({ "Hive A": ["source_updated_after_save"] });
    expect(
      save("v3", {
        sections: [
          { heading: "Hive A", content: "Moved below.", sourceSessionIds: [] },
          {
            heading: "Hive B",
            content: "Supers go on in May (v2). Frames face south.",
            sourceSessionIds: [second, first],
          },
        ],
      }),
    ).toMatchObject({ outcome: "knowledge_page_saved" });
    expect(flagged()).toEqual({ "Hive B": ["source_state_unknown", "source_state_unknown"] });
    expect(baselines()["Hive B"]).toBeNull();
  });

  it("makes a section unknown when it cites a source no earlier version cited", () => {
    const { finalize, save, flagged, baselines, first, second } = setup();
    const third = finalize("third");
    expect(
      save("v2", {
        sections: [
          { heading: "Hive A", content: "Frames face south.", sourceSessionIds: [first, third] },
          { heading: "Hive B", content: "Supers go on in May.", sourceSessionIds: [second] },
        ],
      }),
    ).toMatchObject({ outcome: "knowledge_page_saved" });
    expect(flagged()).toEqual({ "Hive A": ["source_state_unknown", "source_state_unknown"] });
    expect(baselines()["Hive A"]).toBeNull();
  });

  it("keeps the baseline when only the content changes, so a correction still reads as one", () => {
    const { correct, save, flagged, baselines, first, second } = setup();
    const before = baselines();
    correct(first);
    expect(
      save("v2", {
        sections: [
          { heading: "hive a ", content: "Frames now face south-east.", sourceSessionIds: [first] },
          { heading: "Hive B", content: "Supers go on in June.", sourceSessionIds: [second] },
        ],
      }),
    ).toMatchObject({ outcome: "knowledge_page_saved" });
    expect(baselines()).toEqual({ "hive a ": before["Hive A"], "Hive B": before["Hive B"] });
    expect(flagged()).toEqual({ "hive a ": ["source_updated_after_save"] });
  });

  it("keeps the baseline when a citation is only removed", () => {
    const { read, correct, save, flagged, baselines, first, second } = setup();
    expect(
      save(
        "v2",
        {
          sections: [
            { heading: "Hive A", content: "Frames face south.", sourceSessionIds: [first, second] },
            { heading: "Hive B", content: "Supers go on in May.", sourceSessionIds: [second] },
          ],
        },
        tokenOf(read()),
      ),
    ).toMatchObject({ outcome: "knowledge_page_saved" });
    const before = baselines();
    correct(first);
    expect(
      save("v3", {
        sections: [
          { heading: "Hive A", content: "Frames face south.", sourceSessionIds: [first] },
          { heading: "Hive B", content: "Supers go on in May.", sourceSessionIds: [second] },
        ],
      }),
    ).toMatchObject({ outcome: "knowledge_page_saved" });
    expect(baselines()).toEqual(before);
    expect(flagged()).toEqual({ "Hive A": ["source_updated_after_save"] });
  });
});
// advice-p1x6 M-2: a tokenless save carries a baseline over only from a unique predecessor (the heading key once in the
// old page and once in the new, sources a subset); anything else is unknown. Sections are read by position here, since
// the cases have equal headings.
function world() {
  const w = setup();
  const list = () =>
    (w.page().reviewSections ?? []).map(
      (section) => `${section.heading}:${section.sources.flatMap((s) => s.reasons).join("|")}`,
    );
  const stored = () => {
    const row = w.db.prepare("SELECT sections_json, sourced_through FROM knowledge_pages WHERE slug = ?").get(SLUG) as {
      sections_json: string;
      sourced_through: string | null;
    };
    return (
      JSON.parse(row.sections_json) as Array<{ heading: string; content: string; sourcedThrough?: string | null }>
    ).map(
      (section) =>
        [section.content, "sourcedThrough" in section ? section.sourcedThrough : row.sourced_through] as const,
    );
  };
  const notes = (a: string, b: string): KnowledgePageSection[] => [
    { heading: "Notes", content: a, sourceSessionIds: [w.first] },
    { heading: "Notes", content: b, sourceSessionIds: [w.first] },
  ];
  /** Two "Notes" sections citing `first`; after a correction only the first is reviewed, so their baselines differ. */
  const twoNotesFirstReviewed = () => {
    expect(w.save("n1", { sections: notes("first v1", "second v1") }, tokenOf(w.read()))).toMatchObject({
      outcome: "knowledge_page_saved",
    });
    w.correct(w.first);
    expect(list()).toEqual(["Notes:source_updated_after_save", "Notes:source_updated_after_save"]);
    expect(
      w.save(
        "n2",
        { upsertSections: [{ heading: "Notes", content: "first v2", sourceSessionIds: [w.first] }] },
        tokenOf(w.read()),
      ),
    ).toMatchObject({ outcome: "knowledge_page_saved" });
    expect(list()).toEqual(["Notes:source_updated_after_save"]);
    const [newer, older] = stored().map(([, baseline]) => baseline);
    expect(newer! > older!).toBe(true);
    return { newer, older };
  };
  return { ...w, list, stored, notes, twoNotesFirstReviewed };
}

describe("advice-p1x6 M-2: only a unique predecessor hands its baseline on", () => {
  it("K1 (p8): the second of two equal headings never gets the first one's newer baseline", () => {
    const w = world();
    w.twoNotesFirstReviewed();
    expect(w.save("n3", { sections: w.notes("first v2", "second v1") })).toMatchObject({
      outcome: "knowledge_page_saved",
    });
    expect(w.stored().map(([, baseline]) => baseline)).toEqual([null, null]);
    expect(w.list()).toEqual(["Notes:source_state_unknown", "Notes:source_state_unknown"]);
  });

  it("K2: a heading once in the old page and twice in the new is unknown for both", () => {
    const w = world();
    w.correct(w.first);
    expect(
      w.save("s2", {
        sections: [
          { heading: "Hive A", content: "Frames face south (v).", sourceSessionIds: [w.first] },
          { heading: " hive a", content: "A new claim.", sourceSessionIds: [w.first] },
          { heading: "Hive B", content: "Supers go on in May (v).", sourceSessionIds: [w.second] },
        ],
      }),
    ).toMatchObject({ outcome: "knowledge_page_saved" });
    const [a1, a2, b] = w.stored();
    expect([a1![1], a2![1]]).toEqual([null, null]);
    expect(b![1]).not.toBeNull();
    expect(w.list()).toEqual(["Hive A:source_state_unknown", " hive a:source_state_unknown"]);
  });

  it("K3: two equal headings swapped keep nothing (the reviewed one's baseline does not move to the other)", () => {
    const w = world();
    w.twoNotesFirstReviewed();
    expect(w.save("n3", { sections: w.notes("second v1", "first v2") })).toMatchObject({
      outcome: "knowledge_page_saved",
    });
    expect(w.stored().map(([, baseline]) => baseline)).toEqual([null, null]);
  });

  it("K4: one of two equal headings removed leaves the other unknown, whichever it was", () => {
    const w = world();
    w.twoNotesFirstReviewed();
    expect(
      w.save("n3", { sections: [{ heading: "Notes", content: "second v1", sourceSessionIds: [w.first] }] }),
    ).toMatchObject({ outcome: "knowledge_page_saved" });
    expect(w.stored()).toEqual([["second v1", null]]);
    expect(w.list()).toEqual(["Notes:source_state_unknown"]);
  });

  it("K5: a unique heading with a citation removed keeps its baseline exactly; the other section too", () => {
    const w = world();
    expect(
      w.save(
        "u2",
        {
          sections: [
            { heading: "Hive A", content: "Frames face south.", sourceSessionIds: [w.first, w.second] },
            { heading: "Hive B", content: "Supers go on in May.", sourceSessionIds: [w.second] },
          ],
        },
        tokenOf(w.read()),
      ),
    ).toMatchObject({ outcome: "knowledge_page_saved" });
    const before = w.stored().map(([, baseline]) => baseline);
    w.correct(w.first);
    expect(
      w.save("u3", {
        sections: [
          { heading: "Hive A", content: "Frames face south.", sourceSessionIds: [w.first] },
          { heading: "Hive B", content: "Supers go on in May.", sourceSessionIds: [w.second] },
        ],
      }),
    ).toMatchObject({ outcome: "knowledge_page_saved" });
    expect(w.stored().map(([, baseline]) => baseline)).toEqual(before);
    expect(w.list()).toEqual(["Hive A:source_updated_after_save"]);
  });

  it("K6: a save from a read clears the unknown state of both equal headings", () => {
    const w = world();
    w.twoNotesFirstReviewed();
    w.save("n3", { sections: w.notes("first v2", "second v1") });
    expect(w.save("n4", { sections: w.notes("first v3", "second v3") }, tokenOf(w.read()))).toMatchObject({
      outcome: "knowledge_page_saved",
    });
    expect(w.list()).toEqual([]);
  });

  it("K7: the counts see the headings as stored, after redaction", () => {
    const w = world();
    const secret = (letter: string) => `Deploy ghp_${letter.repeat(36)}`;
    const deploy = (heading: string): KnowledgePageSection => ({
      heading,
      content: "Use the deploy key.",
      sourceSessionIds: [w.first],
    });
    const hiveB: KnowledgePageSection = {
      heading: "Hive B",
      content: "Supers go on in May.",
      sourceSessionIds: [w.second],
    };
    expect(w.save("r1", { sections: [deploy(secret("A")), hiveB] }, tokenOf(w.read()))).toMatchObject({
      outcome: "knowledge_page_saved",
    });
    const kept = w.stored()[0]?.[1];
    expect(kept).not.toBeNull();
    // The same heading again: stored, it is the one redacted heading of the old page, so its baseline stays.
    expect(w.save("r2", { sections: [deploy(secret("A")), hiveB] })).toMatchObject({ outcome: "knowledge_page_saved" });
    expect(w.stored()[0]).toEqual(["Use the deploy key.", kept]);
    // Two different secrets redact to one heading: twice in the new page, so both are unknown.
    expect(w.save("r3", { sections: [deploy(secret("A")), deploy(secret("B")), hiveB] })).toMatchObject({
      outcome: "knowledge_page_saved",
    });
    expect(
      w
        .stored()
        .map(([, baseline]) => baseline)
        .slice(0, 2),
    ).toEqual([null, null]);
  });
});
