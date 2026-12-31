// The findings of the red team, each as its shortest history.
import { afterAll, describe, expect, it } from "vitest";
import { restoreDatabase } from "../../../packages/storage/src/backup.js";
import { undoMigrationsAfter } from "../../helpers/schema-migration-fixture.js";
import { reviewAsEarlier } from "../../helpers/earlier-review.js";
import {
  blank,
  bring,
  cleanup,
  conflicts,
  DIAGRAM,
  fileOf,
  finalize,
  first,
  openPc,
  openRequests,
  row,
  twin,
  type Pc,
} from "./world.js";

const RECORD = "title <> 'Other'";
const SECRET = `Dry. token=gh${""}p_0123456789abcdefghijABCDEFGHIJ012345`;
const sessionOf = (pc: Pc) => String(row(pc, "session_decisions").session_id);
const learn = (pc: Pc, key: string): string => {
  const made = pc.store.recordKnowledge(
    {
      projectRoot: pc.root,
      idempotencyKey: key,
      kind: "gotcha",
      title: key,
      body: key,
      sessionId: sessionOf(pc),
    },
    "agent",
  );
  if (made.outcome !== "knowledge_recorded") throw new Error(made.outcome);
  return made.knowledge.id;
};
type Review = { reviewStatus: "rejected" } | { reviewStatus: "promoted"; knowledgeId: string };
const review = (pc: Pc, given: Review) =>
  reviewAsEarlier(pc, {
    decisionId: String(row(pc, "session_decisions").id),
    projectRoot: pc.root,
    ...given,
  });
const rewrite = (pc: Pc, body: string) =>
  pc.store.updateKnowledge({ projectRoot: pc.root, knowledgeId: String(row(pc, "knowledge").id), body }, "agent");
const savePage = (pc: Pc, content: string) =>
  pc.store.updateKnowledgePage({
    pageId: String(row(pc, "knowledge_pages").id),
    sections: [{ heading: "H", content, sourceSessionIds: [sessionOf(pc)] }],
    seenRequestIds: openRequests(pc),
  });
const chosen = (pc: Pc) => row(pc, "session_decisions").knowledge_id;
const upgraded = (pc: Pc): Pc => {
  undoMigrationsAfter(pc.db, 94);
  pc.store.close();
  return openPc(pc.name, pc.path, pc.projectId);
};
/** A decision promoted to the first of two Knowledge items, on two computers. */
function promoted() {
  const a = first();
  const [k1, k2] = [learn(a, "K1"), learn(a, "K2")];
  review(a, { reviewStatus: "promoted", knowledgeId: k1 });
  return { a, b: twin(a, "B"), k1, k2 };
}
afterAll(cleanup);

describe("H1: the Knowledge a decision or a candidate became is counted and compared", () => {
  it("(a) another choice on A reaches B", () => {
    const { a, b, k2 } = promoted();
    review(a, { reviewStatus: "promoted", knowledgeId: k2 });
    bring(b, fileOf(a));
    expect(chosen(b)).toBe(k2);
  });
  it("(b) another choice on B is not replaced without a word by a review on A", () => {
    const { a, b, k2 } = promoted();
    review(b, { reviewStatus: "promoted", knowledgeId: k2 });
    review(a, { reviewStatus: "rejected" });
    const told = conflicts(bring(b, fileOf(a)));
    expect([chosen(b), told]).toEqual([k2, ["session_decisions:both_changed"]]);
  });
  it("(c) another choice after the preview refuses the import", () => {
    const { a, b, k2 } = promoted();
    review(a, { reviewStatus: "rejected" });
    const input = { bundle: fileOf(a), strategy: "newer-wins" as const };
    const { planDigest } = b.store.previewProjectDataImport(input);
    review(b, { reviewStatus: "promoted", knowledgeId: k2 });
    expect(() => b.store.importProjectData({ ...input, expectedPlanDigest: planDigest })).toThrow();
  });
  it("(d) two choices made apart are listed", () => {
    const a = first();
    const b = twin(a, "B");
    review(a, { reviewStatus: "promoted", knowledgeId: learn(a, "KA") });
    review(b, { reviewStatus: "promoted", knowledgeId: learn(b, "KB") });
    expect(conflicts(bring(b, fileOf(a)))).toContain("session_decisions:both_changed");
  });
});

describe("H2: the diagrams of a Session whose text is the same", () => {
  const at = "2026-03-01T00:00:00.000Z";
  const drawn = (...titles: string[]) => ({
    verification: { status: "in_progress" },
    startedAt: at,
    completedAt: at,
    diagrams: titles.map((title) => ({ kind: "architecture", formatVersion: 1, title, source: DIAGRAM(title) })),
  });
  const titles = (pc: Pc) =>
    pc.db
      .prepare("SELECT title FROM session_diagrams ORDER BY title")
      .all()
      .map(({ title }) => title);
  it("a diagram A drew again reaches B, or B is told", () => {
    const a = first("A", drawn("Valve"));
    const b = twin(a, "B");
    finalize(a, drawn("Valve 2"));
    const told = conflicts(bring(b, fileOf(a)));
    expect(row(b, "session_diagrams").title === "Valve 2" || told.includes("session_diagrams:both_changed")).toBe(true);
  });
  it("a second diagram A drew is not taken from both computers when B only wrote another title", () => {
    const a = first("A", drawn("Valve"));
    const b = twin(a, "B");
    b.store.updateSessionTitle({ sessionId: sessionOf(b), title: "By B" });
    finalize(a, drawn("Valve", "Pump"));
    const told = [conflicts(bring(b, fileOf(a))), conflicts(bring(a, fileOf(b)))];
    expect([titles(a), titles(b), told]).not.toEqual([["Valve"], ["Valve"], [[], []]]);
  });
  it("a diagram A left out does not come back with an older file", () => {
    const a = first("A", drawn("Pump", "Valve"));
    const older = fileOf(a);
    finalize(a, drawn("Valve"));
    bring(a, older);
    expect(titles(a)).toEqual(["Valve"]);
  });
});

describe("H2: a diagram left out on B", () => {
  it("and restored on A is not deleted here without a word", () => {
    const drawn = (...titles: string[]) => ({
      verification: { status: "in_progress" },
      diagrams: titles.map((title) => ({ kind: "architecture", formatVersion: 1, title, source: DIAGRAM(title) })),
    });
    const a = first("A", drawn("Valve", "Pump"));
    const diagramId = String(row(a, "session_diagrams", "title = 'Pump'").id);
    a.store.setDiagramVoid({ diagramId, voided: true, reason: "x" });
    const b = twin(a, "B");
    a.store.setDiagramVoid({ diagramId, voided: false, reason: "Wanted." });
    finalize(b, { ...drawn("Valve"), idempotencyKey: String(row(b, "sessions", RECORD).idempotency_key) });
    const told = conflicts(bring(a, fileOf(b)));
    expect(told.length > 0 || row(a, "session_diagrams", "title = 'Pump'") !== undefined).toBe(true);
  });
});

describe("M1: rows alike before the upgrade", () => {
  it("an edit on one computer alone travels when the files only go one way", () => {
    let a = first();
    let b = twin(a, "B");
    [a, b] = [upgraded(a), upgraded(b)];
    bring(b, fileOf(a));
    rewrite(a, "edit 1");
    bring(b, fileOf(a));
    rewrite(a, "edit 2");
    const told = conflicts(bring(b, fileOf(a)));
    expect([row(b, "knowledge").body, told]).toEqual(["edit 2", []]);
  });
});

describe("M2: a row masked as it was added", () => {
  it("is not told as changed on both computers when only A edited it", () => {
    const a = first();
    const file = fileOf(a);
    file.tables.knowledge![0]!.body = SECRET;
    const b = blank("B");
    b.projectId = a.projectId;
    bring(b, file);
    rewrite(a, "Clean.");
    expect(conflicts(bring(b, fileOf(a)))).not.toContain("knowledge:both_changed");
  });
  it("masked on the way in over a row, is blocked, writes nothing again, and a later clean copy is taken", () => {
    const a = first();
    const b = twin(a, "B");
    rewrite(a, "x");
    const masked = fileOf(a);
    masked.tables.knowledge![0]!.body = SECRET;
    const vv = row(b, "knowledge").vv;
    for (let i = 0; i < 3; i += 1) expect(conflicts(bring(b, masked))).toEqual(["knowledge:blocked"]);
    expect(row(b, "knowledge").vv).toBe(vv);
    rewrite(a, "clean");
    expect(conflicts(bring(b, fileOf(a)))).toEqual([]);
    expect(row(b, "knowledge").body).toBe("clean");
  });
});

describe("M3: a page update request that was answered", () => {
  it("does not come back with an older file", () => {
    const a = first();
    const b = twin(a, "B");
    const older = fileOf(b);
    savePage(a, "v1");
    expect(openRequests(a)).toEqual([]);
    bring(a, older);
    expect(openRequests(a)).toEqual([]);
  });
  it("and then a file sent again writes nothing", () => {
    const a = first();
    const b = twin(a, "B");
    const older = fileOf(b);
    savePage(a, "v1");
    bring(a, older);
    const file = fileOf(a);
    bring(b, file);
    expect(bring(b, file).changed).toBe(false);
  });
});

describe("what was tried and holds", () => {
  it("a restored computer counts under a new code, and what it changes after is told in both directions", () => {
    const a = first();
    let b = twin(a, "B");
    const made = b.store.createBackup() as unknown as { created: { fileName: string } };
    rewrite(b, "before the restore");
    bring(a, fileOf(b));
    const source = `${b.store.backupDirectory!}/${made.created.fileName}`;
    b.store.close();
    restoreDatabase({ source, databasePath: b.path, upgradeAllowedAt: null, initializeStaging: () => undefined });
    b = openPc("B", b.path, a.projectId);
    rewrite(b, "after the restore");
    const [fromA, fromB] = [fileOf(a), fileOf(b)];
    expect([conflicts(bring(a, fromB)), conflicts(bring(b, fromA))]).toEqual([
      ["knowledge:both_changed"],
      ["knowledge:both_changed"],
    ]);
  });
  it("a project deleted, taken back from an old file and changed is told", () => {
    const a = first();
    const b = twin(a, "B");
    const old = fileOf(a);
    rewrite(b, "b1");
    bring(a, fileOf(b));
    b.store.deleteProject(b.projectId, String(b.store.getProjectById(b.projectId)!.name));
    b.store.importProjectData({ bundle: old, strategy: "newer-wins", takeBack: [b.projectId] });
    b.store.updateProject(b.projectId, { status: "tracked" });
    rewrite(b, "b2");
    expect(conflicts(bring(a, fileOf(b)))).toContain("knowledge:both_changed");
    expect(row(a, "knowledge").body).toBe("b1");
  });
  it("a file without counts: once taken in it is an older copy, and one that differed before is told", () => {
    const uncounted = (pc: Pc) => {
      const file = fileOf(pc);
      for (const rows of Object.values(file.tables)) for (const each of rows!) delete each.vv;
      return file;
    };
    const a = first();
    const file = uncounted(a);
    // The first time joins the count the file's copy has from what it says.
    expect([bring(a, file).changed, bring(a, file).changed]).toEqual([true, false]);
    rewrite(a, "later");
    expect(conflicts(bring(a, file))).toEqual([]);
    expect(row(a, "knowledge").body).toBe("later");
    const c = first();
    const unseen = uncounted(c);
    rewrite(c, "later");
    expect(conflicts(bring(c, unseen))).toEqual(["knowledge:order_unknown"]);
    expect(row(c, "knowledge").body).toBe("later");
  });
  it("a page body saved on B after the preview of A's body refuses the import", () => {
    const a = first();
    savePage(a, "v1");
    const b = twin(a, "B");
    savePage(a, "v2 by A");
    const input = { bundle: fileOf(a), strategy: "newer-wins" as const };
    const { planDigest } = b.store.previewProjectDataImport(input);
    savePage(b, "v2 by B");
    expect(() => b.store.importProjectData({ ...input, expectedPlanDigest: planDigest })).toThrow();
    expect(row(b, "knowledge_pages").sections_json).toContain("v2 by B");
  });
  it("an import that fails half way leaves nothing, and the same file then imports whole", () => {
    const a = first();
    const b = twin(a, "B");
    rewrite(a, "A's");
    a.store.updateSessionTitle({ sessionId: sessionOf(a), title: "By A" });
    const says = () =>
      JSON.stringify([row(b, "knowledge"), row(b, "sessions", "title <> 'Other'"), row(b, "change_revisions")]);
    const was = says();
    b.db.exec("CREATE TEMP TRIGGER stop BEFORE UPDATE OF vv ON knowledge BEGIN SELECT RAISE(ABORT, 'stopped'); END");
    expect(() => b.store.importProjectData({ bundle: fileOf(a), strategy: "newer-wins" })).toThrow();
    expect(says()).toBe(was);
    b.db.exec("DROP TRIGGER stop");
    expect(conflicts(bring(b, fileOf(a)))).toEqual([]);
    expect([row(b, "knowledge").vv, row(b, "sessions", RECORD).vv]).toEqual([
      row(a, "knowledge").vv,
      row(a, "sessions", RECORD).vv,
    ]);
  });
});
