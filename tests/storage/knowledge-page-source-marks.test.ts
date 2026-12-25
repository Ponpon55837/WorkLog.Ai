import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { KnowledgePageRecord, KnowledgePageSection } from "../../packages/core/src/index.js";
import { redactDatabase } from "../../packages/storage/src/database-redaction.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { undoMigrationsAfter } from "../helpers/schema-migration-fixture.js";

/*
 * A cited source needs a check when `s ∈ P(σ) ∨ content_seq(s) > k(σ)`: the order of this database's writes, never a
 * time of another computer (#659).
 */

const SLUG = "architecture";
const HOUR = 3_600_000;
const stores: WorkIntelligenceStore[] = [];
const roots: string[] = [];
let computers = 0;

const database = (store: WorkIntelligenceStore) => (store as unknown as { db: DatabaseSync }).db;

afterEach(() => {
  vi.useRealTimers();
  for (const store of stores.splice(0)) if (database(store).isOpen) store.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** One computer with the fictional project; `others` share its project folder and hold a database of their own. */
function computer(root?: string) {
  if (!root) {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.UTC(2030, 0, 1, 8));
  }
  const directory = mkdtempSync(join(tmpdir(), "wi-source-marks-"));
  roots.push(directory);
  const projectRoot = root ?? join(directory, "apiary");
  mkdirSync(projectRoot, { recursive: true });
  const databasePath = join(directory, "work.db");
  const open = () => {
    const opened = new WorkIntelligenceStore(databasePath, { backup: { directory: join(directory, "backups") } });
    stores.push(opened);
    return opened;
  };
  const store = open();
  const tick = (ms = 1) => vi.advanceTimersByTime(ms);
  let calls = 0;
  const name = `c${(computers += 1)}`;
  const finalize = (key: string, on = store) => {
    tick();
    const result = on.finalizeSession({
      projectRoot,
      idempotencyKey: key,
      title: `Session ${key}`,
      summary: `${key} summary.`,
      changedFiles: [],
      verification: { status: "passed" },
    });
    if (result.outcome !== "finalized") throw new Error("Expected finalize");
    return result.session.id;
  };
  const correct = (sessionId: string, text = `Corrected ${(calls += 1)}.`, on = store) => {
    tick();
    const result = on.updateSessionSummary({ sessionId, idempotencyKey: `correct-${text}`, summary: text });
    if (result.outcome !== "summary_updated") throw new Error(`Expected a correction, got ${result.outcome}.`);
  };
  const read = (on = store) => {
    tick();
    const result = on.getKnowledgePageContext({ projectRoot, slug: SLUG });
    if (result.outcome !== "knowledge_page_context" || !("mode" in result)) throw new Error("Expected a read.");
    return result;
  };
  const save = (sections: KnowledgePageSection[], token: string, upsert = false, on = store) => {
    tick();
    const result = on.saveKnowledgePage({
      projectRoot,
      slug: SLUG,
      idempotencyKey: `${name}-save-${(calls += 1)}`,
      ...(upsert ? { upsertSections: sections } : { sections }),
      reviewToken: token,
    });
    if (result.outcome !== "knowledge_page_saved") throw new Error(`Expected a save, got ${result.outcome}.`);
    return result;
  };
  const page = (on = store): KnowledgePageRecord => {
    const listed = on.listKnowledgePages({ projectRoot });
    if (listed.outcome !== "knowledge_pages") throw new Error("Expected pages.");
    return listed.items.find((item) => item.slug === SLUG)!;
  };
  const flagged = (on = store) =>
    Object.fromEntries(
      (page(on).reviewSections ?? []).map((section) => [
        section.heading,
        section.sources.map((source) => source.sourceSessionId),
      ]),
    );
  const marks = (on = store) =>
    JSON.parse(
      (
        database(on).prepare("SELECT source_marks_json AS marks FROM knowledge_pages WHERE slug = ?").get(SLUG) as {
          marks: string;
        }
      ).marks,
    ) as Array<{ k: number; stale: string[] }>;
  const projectId = () => store.listProjects()[0]!.id;
  return {
    store,
    open,
    projectRoot,
    databasePath,
    directory,
    tick,
    finalize,
    correct,
    read,
    save,
    page,
    flagged,
    marks,
    projectId,
  };
}

const sections = (first: string, second: string, label = "v"): KnowledgePageSection[] => [
  { heading: "Hive A", content: `Frames face south (${label}).`, sourceSessionIds: [first] },
  { heading: "Hive B", content: `Supers go on in May (${label}).`, sourceSessionIds: [second] },
];

/** A page with two sections, each citing its own Session, written from a read. */
function written() {
  const here = computer();
  here.store.updateProject(here.store.addProject("Apiary", here.projectRoot).id, { status: "tracked" });
  const first = here.finalize("first");
  const second = here.finalize("second");
  here.store.requestKnowledgePageUpdate({ projectRoot: here.projectRoot, slug: SLUG });
  here.save(sections(first, second), here.read().reviewToken);
  expect(here.flagged()).toEqual({});
  return { ...here, first, second };
}

/** Takes the whole project of `from` into `to`, newer wins, and lets `to` read it. */
function send(from: ReturnType<typeof computer>, to: ReturnType<typeof computer>) {
  to.tick();
  const bundle = from.store.exportProjectData({ type: "project", projectId: from.projectId() });
  const result = to.store.importProjectData({ bundle, strategy: "newer-wins" });
  to.store.updateProject(to.projectId(), { status: "tracked" });
  return result;
}

describe("a section's sources are checked by the order of this database's writes", () => {
  it("names a source edited between the read and the save", () => {
    const { read, save, correct, flagged, first, second } = written();
    const { reviewToken } = read();
    correct(first);
    save(sections(first, second, "rewritten"), reviewToken);
    expect(flagged()).toEqual({ "Hive A": [first] });
  });

  it("names a source edited between the read and a save of one section", () => {
    const { read, save, correct, flagged, first, second } = written();
    const { reviewToken } = read();
    correct(first);
    save([sections(first, second, "rewritten")[0]!], reviewToken, true);
    expect(flagged()).toEqual({ "Hive A": [first] });
  });

  it("keeps the other section's mark when one section is saved", () => {
    const { read, save, correct, flagged, marks, first, second } = written();
    correct(second);
    const before = marks()[1];
    save([sections(first, second, "rewritten")[0]!], read().reviewToken, true);
    expect(marks()[1]).toEqual(before);
    expect(flagged()).toEqual({ "Hive B": [second] });
  });

  it("compares no time: an edit by a clock behind the save is named, a source dated in the future is cleared by a save", () => {
    const behind = written();
    vi.setSystemTime(Date.now() - 24 * HOUR);
    behind.correct(behind.first);
    expect(behind.flagged()).toEqual({ "Hive A": [behind.first] });

    vi.setSystemTime(Date.now() + 9000 * HOUR);
    behind.correct(behind.second);
    vi.setSystemTime(Date.now() - 9000 * HOUR);
    behind.save(sections(behind.first, behind.second, "checked"), behind.read().reviewToken);
    expect(behind.flagged()).toEqual({});
    behind.store.updateKnowledgePage({
      pageId: behind.page().id,
      sections: sections(behind.first, behind.second, "web"),
      baseVersion: behind.page().version,
    });
    expect(behind.flagged()).toEqual({});
  });

  it("gives the list, the pending pages, the reminder and the page read the same sources", () => {
    const { store, projectRoot, correct, page, flagged, read, projectId, first } = written();
    correct(first);
    const expected = [{ heading: "Hive A", sources: [expect.objectContaining({ sourceSessionId: first })] }];
    expect(page().reviewSections).toEqual(expected);
    const listed = store.listKnowledgePages({ projectRoot });
    if (listed.outcome !== "knowledge_pages") throw new Error("Expected pages.");
    expect(listed.items[0]!.reviewSections).toEqual(expected);
    expect(read().page.reviewSections).toEqual(expected);
    const attention = store.getAttention({ projectId: projectId() });
    if (attention.outcome !== "attention") throw new Error("Expected reminders.");
    expect(attention.items).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: "knowledge_page", reason: "review" })]),
    );
    expect(Object.keys(flagged())).toEqual(["Hive A"]);
  });

  it("moves no mark and no reviewed position when the page is listed or read", () => {
    const { store, projectRoot, correct, read, first, databasePath } = written();
    correct(first);
    const snapshot = () => {
      const probe = new DatabaseSync(databasePath, { readOnly: true });
      try {
        return probe
          .prepare(
            `SELECT source_marks_json, reviewed_through_revision, review_basis_json,
               covered_through_completed_at, covered_through_session_id FROM knowledge_pages`,
          )
          .all();
      } finally {
        probe.close();
      }
    };
    const before = snapshot();
    store.listKnowledgePages({ projectRoot });
    read();
    store.getAttention();
    expect(snapshot()).toEqual(before);
  });

  it("does not check a source for a link or a sources-only edit, and checks it once its text is masked", () => {
    const here = written();
    const { store, finalize, flagged, first, second, databasePath, directory } = here;
    const other = finalize("other");
    expect(
      store.linkSessions({ sessionId: first, relatedSessionId: other, relation: "related", linked: true }).outcome,
    ).toContain("link");
    store.updateSessionMetadata({
      sessionId: second,
      changedFiles: [],
      changedFilesProvenance: [],
    });
    expect(flagged()).toEqual({});

    const token = ["ghp", "Ab1".repeat(12)].join("_");
    database(store).prepare("UPDATE sessions SET summary = ? WHERE id = ?").run(`Token ${token}.`, first);
    here.save(sections(first, second, "read the raw text"), here.read().reviewToken);
    expect(flagged()).toEqual({});
    store.close();
    redactDatabase({ databasePath, apply: true, backup: { directory: join(directory, "backups") } });
    const reopened = here.open();
    expect(flagged(reopened)).toEqual({ "Hive A": [first] });
  });

  it("refuses a read token without the revision its read started at", () => {
    const { store, projectRoot, read, first, second } = written();
    const payload = JSON.parse(Buffer.from(read().reviewToken.slice(5), "base64url").toString("utf8")) as object;
    const { sr, ...old } = payload as { sr: number };
    expect(sr).toBeGreaterThan(0);
    const result = store.saveKnowledgePage({
      projectRoot,
      slug: SLUG,
      idempotencyKey: "old-token",
      sections: sections(first, second, "old"),
      reviewToken: `kpr3.${Buffer.from(JSON.stringify(old), "utf8").toString("base64url")}`,
    });
    expect(result).toMatchObject({ outcome: "invalid_review_token" });
  });

  it("drops a permanently deleted Session from what a section still has to check", () => {
    const { store, first, marks, databasePath } = written();
    const writer = new DatabaseSync(databasePath);
    writer.prepare("UPDATE knowledge_pages SET source_marks_json = ?").run(
      JSON.stringify([
        { k: 0, stale: [first] },
        { k: 0, stale: [] },
      ]),
    );
    writer.close();
    store.setSessionVoid({ sessionId: first, voided: true, reason: "Fictional." });
    store.deleteSession(first);
    expect(marks()[0]!.stale).toEqual([]);
  });
});

describe("a page taken from another computer's file", () => {
  /** `A` has the written page and `B` has received it once. */
  function pair() {
    const a = written();
    const b = computer(a.projectRoot);
    send(a, b);
    return { a, b };
  }

  it("names nothing when the sources here are the file's, and marks every landed section", () => {
    const { b } = pair();
    expect(b.flagged()).toEqual({});
    expect(b.marks().map((mark) => mark.stale)).toEqual([[], []]);
  });

  it("names a source whose copy here differs from the file's, and keeps a section held here unchanged", () => {
    const { a, b } = pair();
    b.correct(a.second, "B's own correction.", b.store);
    a.tick(1000);
    a.save([sections(a.first, a.second, "rewritten on A")[0]!], a.read().reviewToken, true);
    const held = b.marks()[1];
    send(a, b);
    expect(b.page().sections[0]!.content).toContain("rewritten on A");
    expect(b.marks()[1]).toEqual(held);
    expect(b.flagged()).toEqual({ "Hive B": [a.second] });
  });

  it("names a source edited after the section's baseline, as the file says", () => {
    const { a, b } = pair();
    a.tick(1000);
    a.save(sections(a.first, a.second, "rewritten on A"), a.read().reviewToken);
    a.correct(a.first, "A's later correction.");
    send(a, b);
    expect(b.flagged()).toEqual({ "Hive A": [a.first] });
  });

  it("names a source here when an import brings its edit, dated before the section was written", () => {
    const { a, b } = pair();
    a.correct(a.first, "An edit A makes before B writes.");
    b.tick(HOUR);
    b.save(sections(a.first, a.second, "written on B"), b.read(b.store).reviewToken, false, b.store);
    send(a, b);
    expect(b.flagged()).toEqual({ "Hive A": [a.first] });
  });
});

describe("the upgrade lands every section by the released rules", () => {
  const moved = (db: DatabaseSync) => ({
    revisions: db.prepare("SELECT data_revision, audit_revision FROM change_revisions").all(),
    stamps: db
      .prepare("SELECT id, change_seq, content_seq, receipt_revision, updated_at FROM sessions ORDER BY id")
      .all(),
    queued: db.prepare("SELECT * FROM record_changes").all(),
    pages: db.prepare("SELECT sections_json, sourced_through, updated_at FROM knowledge_pages").all(),
    triggers: db.prepare("SELECT tbl_name, name, sql FROM sqlite_master WHERE type = 'trigger' ORDER BY rowid").all(),
  });

  it("gives the same verdict for each section before and after, and moves nothing else", () => {
    const here = written();
    const { store, correct, finalize, flagged, first, second, read, save } = here;
    const linked = finalize("linked");
    const voided = finalize("voided");
    store.requestKnowledgePageUpdate({ projectRoot: here.projectRoot, slug: SLUG });
    save(
      [
        ...sections(first, second, "before the upgrade"),
        { heading: "Linked", content: "Smoke first.", sourceSessionIds: [linked] },
        { heading: "Voided", content: "Feed late.", sourceSessionIds: [voided] },
      ],
      read().reviewToken,
    );
    correct(first);
    store.linkSessions({ sessionId: linked, relatedSessionId: second, relation: "related", linked: true });
    store.setSessionVoid({ sessionId: voided, voided: true, reason: "Fictional." });
    const before = flagged();
    expect(before).toEqual({ "Hive A": [first], Voided: [voided] });

    const db = database(store);
    undoMigrationsAfter(db, 77);
    const untouched = moved(db);
    store.close();
    const upgraded = here.open();
    expect(moved(database(upgraded))).toEqual(untouched);
    expect(flagged(upgraded)).toEqual(before);
    const revision = (
      database(upgraded).prepare("SELECT data_revision AS r FROM change_revisions").get() as { r: number }
    ).r;
    expect(here.marks(upgraded).map((mark) => mark.k)).toEqual([revision, revision, revision, revision]);
    expect(here.marks(upgraded).map((mark) => mark.stale)).toEqual([[first], [], [], [voided]]);
  });
});
