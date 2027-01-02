import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { KnowledgePageRecord, KnowledgePageSection } from "../../packages/core/src/index.js";
import { redactDatabase } from "../../packages/storage/src/database-redaction.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { withoutTableTriggers } from "../../packages/storage/src/table-triggers.js";
import { buildProjections } from "../helpers/build-projections.js";
import { applyMigrationsThrough, undoMigrationsAfter } from "../helpers/schema-migration-fixture.js";
import { importChoosing } from "../helpers/import-choices.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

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
  const directory = makeTemporaryDirectory("wi-source-marks-");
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
  const bundle = from.store.exportProjectData({ projectIds: [from.projectId()] });
  const result = importChoosing(to.store, { bundle, strategy: "newer-wins" });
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
    buildProjections(store);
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
      store.linkSessions({ sessionId: first, relatedSessionId: other, relation: "related", linked: true }, "agent")
        .outcome,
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

describe("marks that nobody can read are of sources nobody checked", () => {
  /** One more than JavaScript counts exactly, and no whole number: a number to SQL, and no mark to anybody. */
  const NUMBERS = ["1.5", "9007199254740992"];
  const ONE = { k: 9_000_000, stale: [] };

  function storeMarks(here: ReturnType<typeof written>, text: string, slug = SLUG) {
    const writer = new DatabaseSync(here.databasePath);
    writer.prepare("UPDATE knowledge_pages SET source_marks_json = ? WHERE slug = ?").run(text, slug);
    writer.close();
  }

  const textOf = (here: ReturnType<typeof written>, slug = SLUG) =>
    (
      database(here.store)
        .prepare("SELECT source_marks_json AS marks FROM knowledge_pages WHERE slug = ?")
        .get(slug) as { marks: string | null }
    ).marks;

  it.each(NUMBERS)("keeps no name of a deleted Session, and every other source to be checked (k %s)", (k) => {
    const here = written();
    const { store, projectRoot, first, second } = here;
    store.requestKnowledgePageUpdate({ projectRoot, slug: "overview", title: "Overview", question: "Which hives?" });
    const otherRead = store.getKnowledgePageContext({ projectRoot, slug: "overview" });
    if (!("reviewToken" in otherRead)) throw new Error("Expected a read.");
    const otherSaved = store.saveKnowledgePage({
      projectRoot,
      slug: "overview",
      idempotencyKey: "other-page",
      sections: [{ heading: "Hives", content: "Two hives.", sourceSessionIds: [second] }],
      reviewToken: otherRead.reviewToken,
    });
    expect(otherSaved.outcome).toBe("knowledge_page_saved");
    const other = JSON.stringify([ONE]);
    storeMarks(here, other, "overview");
    storeMarks(here, `[{"k":9000000,"stale":["${first}"]},{"k":${k},"stale":[]}]`);
    store.setSessionVoid({ sessionId: first, voided: true, reason: "Fictional." });
    store.deleteSession(first);
    expect(textOf(here)).toBeNull();
    expect(here.flagged()["Hive B"]).toEqual([second]);
    expect(textOf(here, "overview")).toBe(other);
    // An edit that does not check Hive B does not say that somebody did.
    here.finalize("third");
    here.save(
      [{ heading: "Hive A", content: "Frames face east.", sourceSessionIds: [] }],
      here.read().reviewToken,
      true,
    );
    expect(here.flagged()["Hive B"]).toEqual([second]);
  });

  it("leaves marks that hold no name of the deleted Session as they are", () => {
    const here = written();
    const text = `[{"k":1.5,"stale":["${here.second}"]}]`;
    storeMarks(here, text);
    here.store.setSessionVoid({ sessionId: here.first, voided: true, reason: "Fictional." });
    here.store.deleteSession(here.first);
    expect(textOf(here)).toBe(text);
    expect(here.flagged()["Hive B"]).toEqual([here.second]);
  });

  it.each([...NUMBERS.map((k) => `[{"k":${k},"stale":[]},{"k":9000000,"stale":[]}]`), "not json"])(
    "does not call a section checked that an update of another one leaves alone (%s)",
    (text) => {
      const here = written();
      storeMarks(here, text);
      here.save([sections(here.first, here.second, "rewritten")[0]!], here.read().reviewToken, true);
      expect(here.flagged()).toEqual({ "Hive B": [here.second] });
    },
  );

  it("does not call a section checked that the write did not read", () => {
    const here = written();
    storeMarks(here, "not json");
    const saved = here.store.saveKnowledgePage({
      projectRoot: here.projectRoot,
      slug: SLUG,
      idempotencyKey: "without-a-read",
      sections: sections(here.first, here.second),
    });
    expect(saved.outcome).toBe("knowledge_page_saved");
    expect(here.flagged()).toEqual({ "Hive A": [here.first], "Hive B": [here.second] });
  });

  it("does not call a section checked that an import keeps", () => {
    const here = written();
    const there = computer(here.projectRoot);
    send(here, there);
    // The other computer writes Hive A anew; Hive B is the one of both.
    there.save([sections(here.first, here.second, "there")[0]!], there.read().reviewToken, true);
    storeMarks(here, "not json");
    expect(here.flagged()).toEqual({ "Hive A": [here.first], "Hive B": [here.second] });
    send(there, here);
    expect(here.page().sections[0]!.content).toContain("there");
    expect(here.flagged()["Hive B"]).toEqual([here.second]);
  });
});

describe("a read counts only the sections it showed", () => {
  const SLUG_AT = (projectRoot: string) => ({ projectRoot, slug: SLUG });

  function focused(here: ReturnType<typeof written>, headings: string[]) {
    here.tick();
    const result = here.store.getKnowledgePageContext({ ...SLUG_AT(here.projectRoot), headings });
    if (result.outcome !== "knowledge_page_context" || !("focused" in result)) throw new Error("Expected a read.");
    return result;
  }

  /** Hive B needs a check, and the read shows Hive A alone. */
  function hiddenB() {
    const here = written();
    here.correct(here.second);
    const read = focused(here, ["Hive A"]);
    expect(read.sections.map((section) => section.heading)).toEqual(["Hive A"]);
    return { ...here, token: read.reviewToken, read: here.read, focusedRead: read };
  }

  it("says which section it left out needs a check, and adds no field to the others", () => {
    const { focusedRead } = hiddenB();
    expect(focusedRead.otherSections).toEqual([{ heading: "Hive B", chars: expect.any(Number), needsReview: true }]);
    const here = written();
    expect(focused(here, ["Hive A"]).otherSections[0]).not.toHaveProperty("needsReview");
  });

  it.each([false, true])("keeps the check of a section it left out, through a save from it (upsert %s)", (upsert) => {
    const { token, save, flagged, read, first, second } = hiddenB();
    const next = sections(first, second, "rewritten");
    save(upsert ? [next[1]!] : next, token, upsert);
    expect(flagged()).toEqual({ "Hive B": [second] });
    // A read that shows the section, saved again, checks it.
    save(upsert ? [next[1]!] : next, read().reviewToken, upsert);
    expect(flagged()).toEqual({});
  });

  it("keeps it through further saves, each from another read that leaves it out, also for an added section", () => {
    const here = hiddenB();
    const { token, save, flagged, first, second } = here;
    const added = { heading: "Hive C", content: "Smoke first.", sourceSessionIds: [second] };
    const unshown = () => focused(here, ["Hive A"]).reviewToken;
    save([added], token, true);
    expect(flagged()).toEqual({ "Hive B": [second], "Hive C": [second] });
    save([{ ...added, content: "Smoke twice." }], unshown(), true);
    expect(flagged()).toEqual({ "Hive B": [second], "Hive C": [second] });
    save([sections(first, second, "from another read")[1]!], unshown(), true);
    expect(flagged()).toEqual({ "Hive B": [second], "Hive C": [second] });
  });

  it("keeps it when a save from that read renames and reorders the sections", () => {
    const { token, save, flagged, first, second } = hiddenB();
    const [a, b] = sections(first, second, "renamed");
    save([{ ...b!, heading: "Hive Z" }, a!], token);
    expect(flagged()).toEqual({ "Hive Z": [second] });
  });

  it("leaves a section rewritten over an unshown one its own unread sources alone", () => {
    const here = written();
    const { first, second } = here;
    const a = (label: string) => ({ heading: "Hive A", content: `A ${label}.`, sourceSessionIds: [first, second] });
    const b = (label: string) => ({ heading: "Hive B", content: `B ${label}.`, sourceSessionIds: [second] });
    here.save([a("1"), b("1")], here.read().reviewToken);
    here.correct(first);
    here.correct(second);
    // A is written again from a full read: it has read both. B still holds the second source unread.
    here.save([a("2")], here.read().reviewToken, true);
    here.correct(first);
    expect(here.flagged()).toEqual({ "Hive A": [first], "Hive B": [second] });
    here.save([a("3")], focused(here, ["Nothing"]).reviewToken, true);
    expect(here.flagged()).toEqual({ "Hive A": [first], "Hive B": [second] });
  });

  it("refuses a token whose unshown sections are not a mask", () => {
    const { token, projectRoot, store, first, second } = hiddenB();
    const payload = JSON.parse(Buffer.from(token.slice(5), "base64url").toString("utf8")) as { hs: string };
    expect(payload.hs).toBe("2");
    for (const hs of [2, "", "x", "-1"]) {
      const forged = `kpr3.${Buffer.from(JSON.stringify({ ...payload, hs }), "utf8").toString("base64url")}`;
      expect(
        store.saveKnowledgePage({
          ...SLUG_AT(projectRoot),
          idempotencyKey: `forged-${JSON.stringify(hs)}`,
          sections: sections(first, second, "forged"),
          reviewToken: forged,
        }),
      ).toMatchObject({ outcome: "invalid_review_token" });
    }
  });

  it("shows every section that needs a check in a review-only read that answers small", () => {
    const here = written();
    here.correct(here.second);
    here.tick();
    const result = here.store.getKnowledgePageContext({ ...SLUG_AT(here.projectRoot), reviewOnly: true });
    if (!("otherSections" in result) || !("sections" in result)) throw new Error("Expected the small answer.");
    expect(result.sections.map((section) => section.heading)).toEqual(["Hive B"]);
    expect(result.otherSections.map((section) => section.heading)).toEqual(["Hive A"]);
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

  it("names a source edited here, whose copy in the file is older than the section", () => {
    const { a, b } = pair();
    b.correct(a.second, "B's own correction.", b.store);
    a.tick(HOUR);
    a.save(sections(a.first, a.second, "rewritten on A"), a.read().reviewToken);
    send(a, b);
    expect(b.flagged()).toEqual({ "Hive B": [a.second] });
  });

  /** The file of `a` after it rewrote both sections, as `change` leaves it. */
  function rewritten(a: ReturnType<typeof written>) {
    a.tick(HOUR);
    a.save(sections(a.first, a.second, "rewritten on A"), a.read().reviewToken);
    return a.store.exportProjectData({ projectIds: [a.projectId()] });
  }

  it("names a source voided here and not in the file", () => {
    const { a, b } = pair();
    b.tick();
    b.store.setSessionVoid({ sessionId: a.second, voided: true, reason: "Fictional." });
    const file = rewritten(a);
    expect(importChoosing(b.store, { bundle: file, strategy: "newer-wins" }).outcome).toBe("project_data_imported");
    expect(b.marks()[1]!.stale).toEqual([a.second]);
  });

  it("names a source the file does not carry, though it is here", () => {
    const { a, b } = pair();
    const file = rewritten(a);
    file.tables.sessions = file.tables.sessions.filter((row) => row.id !== a.second);
    file.tables.work_events = file.tables.work_events.filter((row) => row.session_id !== a.second);
    file.tables.outstanding_items = [];
    expect(importChoosing(b.store, { bundle: file, strategy: "newer-wins" }).outcome).toBe("project_data_imported");
    expect(b.marks()[1]!.stale).toEqual([a.second]);
  });

  it("puts no Session deleted here back among the ones to check", () => {
    const { a, b } = pair();
    b.tick();
    b.store.setSessionVoid({ sessionId: a.second, voided: true, reason: "Fictional." });
    b.store.deleteSession(a.second);
    const file = rewritten(a);
    expect(importChoosing(b.store, { bundle: file, strategy: "newer-wins" }).outcome).toBe("project_data_imported");
    expect(b.page().sections[0]!.content).toContain("rewritten on A");
    expect(b.marks().flatMap((mark) => mark.stale)).not.toContain(a.second);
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

describe("a page whose sources lost their content time in the upgrade", () => {
  it("leaves in a file that names every source named here, and may name one that was only touched", () => {
    const one = written();
    const two = computer(one.projectRoot);
    send(one, two);
    two.correct(one.first, "Two's own correction.", two.store);
    const upgrade = (here: ReturnType<typeof computer>) => {
      undoMigrationsAfter(database(here.store), 77);
      here.store.close();
      const store = here.open();
      return { ...here, store, projectId: () => store.listProjects()[0]!.id };
    };
    const upgradedOne = upgrade(one);
    const upgradedTwo = upgrade(two);
    one.tick(HOUR);
    const read = one.read(upgradedOne.store);
    one.save(sections(one.first, one.second, "rewritten on one"), read.reviewToken, false, upgradedOne.store);
    send(upgradedOne, upgradedTwo);
    expect(two.flagged(upgradedTwo.store)).toEqual({ "Hive A": [one.first] });

    const three = computer(one.projectRoot);
    send(upgradedTwo, three);
    expect(three.flagged()).toEqual({ "Hive A": [one.first] });

    // A link is no edit, but where the time of the content is not known the last touch stands for it.
    two.tick(HOUR);
    upgradedTwo.store.linkSessions(
      {
        sessionId: one.second,
        relatedSessionId: one.first,
        relation: "related",
        linked: true,
      },
      "agent",
    );
    expect(two.flagged(upgradedTwo.store)).toEqual({ "Hive A": [one.first] });
    const four = computer(one.projectRoot);
    send(upgradedTwo, four);
    expect(four.flagged()).toEqual({ "Hive A": [one.first], "Hive B": [one.second] });
  });
});

describe("one source cited by two sections", () => {
  it.each([
    ["the whole page", false],
    ["the one section", true],
  ])("stays to check in the section that was not read until a full read checks it: saving %s", (_, upsert) => {
    const a = written();
    const source = a.first;
    const both = (label: string): KnowledgePageSection[] => [
      { heading: "Hive A", content: `Frames face south (${label}).`, sourceSessionIds: [source] },
      { heading: "Hive B", content: `Supers go on in May (${label}).`, sourceSessionIds: [source] },
    ];
    const b = computer(a.projectRoot);
    send(a, b);
    a.correct(source, "Edited before B writes, received after.");
    b.tick(HOUR);
    b.save(both("written on B"), b.read().reviewToken);

    const named = () => {
      buildProjections(b.store);
      const attention = b.store.getAttention({ projectId: b.projectId() });
      if (attention.outcome !== "attention") throw new Error("Expected reminders.");
      const headings = (sections: KnowledgePageRecord["reviewSections"]) =>
        (sections ?? []).map((section) => [section.heading, section.sources.map((item) => item.sourceSessionId)]);
      return {
        list: headings(b.page().reviewSections),
        agent: headings(b.read().page.reviewSections),
        attention: attention.items.some((item) => item.kind === "knowledge_page" && item.reason === "review"),
      };
    };
    const only = (...names: string[]) => {
      const expected = names.map((heading) => [heading, [source]]);
      return { list: expected, agent: expected, attention: names.length > 0 };
    };
    expect(named()).toEqual(only());

    send(a, b);
    expect(named()).toEqual(only("Hive A", "Hive B"));

    b.tick();
    const partial = b.store.getKnowledgePageContext({
      projectRoot: b.projectRoot,
      slug: SLUG,
      headings: ["Hive A"],
    });
    if (partial.outcome !== "knowledge_page_context") throw new Error("Expected a read.");
    // The save rewrites both sections, or only the one the read did not show.
    b.save(upsert ? [both("A checked")[1]!] : both("A checked"), partial.reviewToken!, upsert);
    if (upsert) b.save([both("A checked")[0]!], b.read().reviewToken, true);
    expect(named()).toEqual(only("Hive B"));

    send(a, b);
    expect(named()).toEqual(only("Hive B"));

    b.save(both("both checked"), b.read().reviewToken);
    expect(named()).toEqual(only());
    send(a, b);
    expect(named()).toEqual(only());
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
    // Migration 81 generates the report table's triggers again for its new column, so they are compared apart.
    triggers: db
      .prepare(
        `SELECT tbl_name, name, sql FROM sqlite_master
         WHERE type = 'trigger' AND tbl_name <> 'knowledge_feedback' ORDER BY tbl_name, name`,
      )
      .all(),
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
    store.linkSessions({ sessionId: linked, relatedSessionId: second, relation: "related", linked: true }, "agent");
    store.setSessionVoid({ sessionId: voided, voided: true, reason: "Fictional." });
    const before = flagged();
    expect(before).toEqual({ "Hive A": [first], Voided: [voided] });

    const db = database(store);
    undoMigrationsAfter(db, 80);
    const untouched = moved(db);
    // Migration 85 stamps the pages, which moves the revision by design, so everything is compared before it.
    applyMigrationsThrough(db, 84);
    expect(moved(db)).toEqual(untouched);
    const revision = (db.prepare("SELECT data_revision AS r FROM change_revisions").get() as { r: number }).r;
    store.close();
    const upgraded = here.open();
    expect(flagged(upgraded)).toEqual(before);
    expect(here.marks(upgraded).map((mark) => mark.k)).toEqual([revision, revision, revision, revision]);
    expect(here.marks(upgraded).map((mark) => mark.stale)).toEqual([[first], [], [], [voided]]);
  });

  /** The upgrade of `here` from schema 77, after `change` to the old database. */
  function upgradedAfter(here: ReturnType<typeof written>, change: (db: DatabaseSync) => void = () => {}) {
    const db = database(here.store);
    undoMigrationsAfter(db, 77);
    change(db);
    here.store.close();
    return here.open();
  }

  it("reads the content times before it clears them, so a source changed after the section is named", () => {
    const here = written();
    // 1.7.x could date the content after the row's last touch: from a completion time, or from another computer's file.
    const upgraded = upgradedAfter(here, (db) =>
      withoutTableTriggers(db, "sessions", () =>
        db
          .prepare("UPDATE sessions SET content_updated_at = ? WHERE id = ?")
          .run("2030-01-01T09:00:00.000Z", here.first),
      ),
    );
    expect(
      database(upgraded).prepare("SELECT COUNT(*) AS n FROM sessions WHERE content_updated_at IS NOT NULL").get(),
    ).toEqual({ n: 0 });
    expect(here.flagged(upgraded)).toEqual({ "Hive A": [here.first] });
  });

  it("takes a changed revision only for a source the page's position has passed", () => {
    const here = written();
    const late = here.finalize("cited after the position");
    here.save(
      [{ heading: "Hive C", content: "Smoke first.", sourceSessionIds: [late] }],
      here.read().reviewToken,
      true,
    );
    expect(here.flagged()).toEqual({});
    // As a page reviewed before any of its sources was written here.
    const upgraded = upgradedAfter(here, (db) =>
      db.exec("UPDATE knowledge_pages SET reviewed_through_revision = 0, review_basis_json = NULL"),
    );
    expect(here.flagged(upgraded)).toEqual({ "Hive A": [here.first], "Hive B": [here.second] });
  });

  it("leaves the baseline's own instant out, as the releases before 1.8 did", () => {
    const here = written();
    const upgraded = upgradedAfter(here, (db) =>
      db.exec(
        "UPDATE sessions SET content_updated_at = (SELECT json_extract(sections_json, '$[0].sourcedThrough') FROM knowledge_pages)",
      ),
    );
    expect(here.flagged(upgraded)).toEqual({});
  });

  it("keeps what it named through a later save that reads nothing", () => {
    const here = written();
    here.correct(here.first);
    const upgraded = upgradedAfter(here);
    here.tick();
    const saved = upgraded.saveKnowledgePage({
      projectRoot: here.projectRoot,
      slug: SLUG,
      idempotencyKey: "unread",
      sections: sections(here.first, here.second, "written without a read"),
    });
    expect(saved.outcome).toBe("knowledge_page_saved");
    expect(here.flagged(upgraded)).toEqual({ "Hive A": [here.first] });
  });

  it("names a Session that is gone as missing, and holds it in no mark", () => {
    const here = written();
    here.store.setSessionVoid({ sessionId: here.second, voided: true, reason: "Fictional." });
    here.store.deleteSession(here.second);
    const upgraded = upgradedAfter(here);
    expect(here.marks(upgraded).flatMap((mark) => mark.stale)).toEqual([]);
    expect(here.flagged(upgraded)).toEqual({ "Hive B": [here.second] });
  });
});
