// The rows both computers have with another content and nothing to say which came later (#659): a person chooses the
// side, that side is what is there afterwards on both computers, and a row nobody chose is left and asked again.
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { StatementSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { VERSIONED_TABLES, type ImportSide, type VersionedTable } from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { choicesOf, importChoosing, previewWithDifferences } from "../helpers/import-choices.js";
import { IMPORT_PATHS, importInputThrough, type ImportPath } from "../helpers/import-paths.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const START = Date.parse("2026-03-02T09:00:00.000Z");
const undo: Array<() => void> = [];

afterEach(() => {
  vi.useRealTimers();
  for (const step of undo.splice(0).reverse()) step();
});

function computer(projectId?: string) {
  const directory = makeTemporaryDirectory("wi-differences-");
  const root = join(directory, "root");
  mkdirSync(root);
  const store = new WorkIntelligenceStore(join(directory, "work.sqlite"));
  undo.push(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  projectId ??= store.addProject("Fictional", root).id;
  return { store, db: store.databaseHandle, root, projectId };
}
type Computer = ReturnType<typeof computer>;

const drawing = (label: string) => JSON.stringify({ version: 1, nodes: [{ id: "valve", label }], edges: [] });

/** Two computers with the same rows in each counted table. */
function pair(): { a: Computer; b: Computer } {
  vi.useFakeTimers({ now: START, toFake: ["Date"] });
  const a = computer();
  a.store.updateProject(a.projectId, { status: "tracked" });
  const session = (key: string) => {
    const result = a.store.finalizeSession({
      projectRoot: a.root,
      idempotencyKey: key,
      title: `Session ${key}`,
      summary: "A fictional summary.",
      completedAt: new Date(START).toISOString(),
      workSummary: {
        outcomes: ["The valve holds."],
        scope: ["src"],
        decisions: [{ text: `Keep ${key} dry.`, origin: "agent_autonomous" }],
        verification: ["Checked."],
        nextSteps: [`Measure ${key}.`],
      },
      diagrams: [{ kind: "architecture", formatVersion: 1, title: `Valve ${key}`, source: drawing("Valve") }],
      verification: { status: "passed" },
    });
    if (result.outcome !== "finalized") throw new Error(result.outcome);
    return result.session.id;
  };
  const [one, other] = [session("one"), session("other")];
  a.store.linkSessions({ sessionId: one, relatedSessionId: other, linked: true }, "web");
  // One drawn apart from the finalize of its Session is a record of its own.
  a.store.attachDiagram({
    sessionId: one,
    idempotencyKey: "apart",
    kind: "architecture",
    formatVersion: 1,
    title: "Valve apart",
    source: drawing("Valve"),
  });
  a.store.attachEvidence({ sessionId: one, kind: "test", reference: "run", summary: "Passed." });
  a.store.recordKnowledge(
    { projectRoot: a.root, idempotencyKey: "k", kind: "gotcha", title: "Rule", body: "Dry." },
    "agent",
  );
  const b = computer(a.projectId);
  bring(b, a, "bundle");
  return { a, b };
}

const requestTo = (to: Computer, from: Computer, path: ImportPath, strategy: "newer-wins" | "merge" = "newer-wins") =>
  importInputThrough(path, from.store.exportProjectData({ projectIds: [from.projectId] }), {
    remap: [{ from: from.root, to: to.root }],
    strategy,
  });

function bring(to: Computer, from: Computer, path: ImportPath, take?: Parameters<typeof importChoosing>[2]) {
  const result = importChoosing(to.store, requestTo(to, from, path), take);
  to.store.updateProject(to.projectId, { status: "tracked" });
  return result;
}

const oneId = (on: Computer, table: VersionedTable) =>
  String(on.db.prepare(`SELECT id FROM ${table} ORDER BY id`).get()!.id);

/** Every counted table changed on `on` in a way that says so. */
function changeEach(on: Computer, word: string): void {
  const { store, db, root } = on;
  store.updateSessionTitle({ sessionId: oneId(on, "sessions"), title: `Title of ${word}` });
  store.setEvidenceVoid({ evidenceId: oneId(on, "evidence"), voided: true, reason: `Reason of ${word}.` });
  store.updateKnowledge({ projectRoot: root, knowledgeId: oneId(on, "knowledge"), body: `Body of ${word}.` }, "agent");
  store.reviewSessionDecision({
    decisionId: oneId(on, "session_decisions"),
    projectRoot: root,
    reviewStatus: word === "a" ? "confirmed" : "rejected",
  });
  for (const { id } of db.prepare("SELECT id FROM session_diagrams").all()) {
    store.setDiagramVoid({ diagramId: String(id), voided: true, reason: `Reason of ${word}.` });
  }
  store.updateOutstandingItemStatus(oneId(on, "outstanding_items"), word === "a" ? "completed" : "not_needed", "web");
  const link = db.prepare("SELECT session_id, related_session_id FROM session_links").get()!;
  const ends = { sessionId: String(link.session_id), relatedSessionId: String(link.related_session_id) };
  store.linkSessions(
    word === "a" ? { ...ends, linked: false } : { ...ends, relation: "continues", linked: true },
    "web",
  );
}

const said: Partial<Record<VersionedTable, string>> = {
  sessions: "title, summary, work_summary_json",
  evidence: "summary, void_reason",
  session_links: "session_id, relation, removed_at IS NULL AS live",
  knowledge: "title, body",
  session_decisions: "text, review_status",
  session_diagrams: "title, source, void_reason",
  outstanding_items: "text, status",
};

const contentOf = (on: Computer) =>
  Object.fromEntries(
    Object.entries(said).map(([table, columns]) => [
      table,
      on.db.prepare(`SELECT id, ${columns} FROM ${table} ORDER BY id`).all(),
    ]),
  );

/** Everything the database holds of its own data, so that a refused import is seen to write nothing. */
const wholeOf = (on: Computer) =>
  VERSIONED_TABLES.map((table) => on.db.prepare(`SELECT * FROM ${table} ORDER BY id`).all());

describe.each(IMPORT_PATHS)("differences nobody can order (%s)", (path) => {
  it.each<ImportSide>(["file", "local"])(
    "puts the chosen side on both computers and asks nothing again: %s",
    (side) => {
      const { a, b } = pair();
      vi.setSystemTime(START + 60_000);
      changeEach(a, "a");
      vi.setSystemTime(START + 120_000);
      changeEach(b, "b");
      const [ofA, ofB] = [contentOf(a), contentOf(b)];

      const taken = bring(b, a, path, side);
      const asked = taken.asked.length;
      expect([...new Set(taken.asked.map(({ table }) => table))].sort()).toEqual(Object.keys(said).sort());
      expect(taken.taken).toEqual({ file: 0, local: 0, undecided: 0, [side]: asked });
      expect(taken.conflicts).toEqual(Object.fromEntries(Object.keys(taken.conflicts).map((table) => [table, 0])));
      expect(contentOf(b)).toEqual(side === "file" ? ofA : ofB);

      // The answer follows both copies: the other computer takes it, and neither is asked again.
      const back = bring(a, b, path);
      expect(back.asked).toEqual([]);
      expect(contentOf(a)).toEqual(side === "file" ? ofA : ofB);
      for (const [to, from] of [
        [b, a],
        [a, b],
        [b, a],
      ] as const) {
        const again = bring(to, from, path);
        expect([again.asked, again.changed]).toEqual([[], false]);
      }
    },
  );

  it.each<ImportSide>(["file", "local"])("asks again where both computers chose, each its own content: %s", (side) => {
    const { a, b } = pair();
    changeEach(a, "a");
    changeEach(b, "b");
    // Each answers from the file made before the other did.
    const [toB, toA] = [requestTo(b, a, path), requestTo(a, b, path)];
    const asked = importChoosing(b.store, toB, side).asked.map(({ table }) => table);
    importChoosing(a.store, toA, side);
    // A change after its own answer has not seen the other computer's.
    a.store.updateSessionTitle({ sessionId: oneId(a, "sessions"), title: "Title after the answer" });
    expect(contentOf(a)).not.toEqual(contentOf(b));

    const again = bring(b, a, path, "file");
    expect(again.asked.map(({ table }) => table)).toEqual(asked);
    expect(new Set(again.asked.map(({ origin }) => origin))).toEqual(new Set(["both_changed"]));
    expect(bring(a, b, path).asked).toEqual([]);
    expect(contentOf(a)).toEqual(contentOf(b));
  });

  it("leaves what nobody chose, writes nothing for it and lists it again", () => {
    const { a, b } = pair();
    changeEach(a, "a");
    changeEach(b, "b");
    const before = wholeOf(b);
    const first = bring(b, a, path);
    expect(first.taken).toEqual({ file: 0, local: 0, undecided: first.asked.length });
    expect(first.asked.length).toBeGreaterThanOrEqual(Object.keys(said).length);
    // The histories of the file's own changes are records of their own, which only ever add up.
    const written = Object.entries(first.additions).filter(([, count]) => count > 0);
    expect(written.map(([table]) => table).sort()).toEqual([
      "knowledge_audit",
      "outstanding_item_events",
      "void_audit",
      "work_events",
    ]);
    expect(Object.values(first.updates).every((count) => count === 0)).toBe(true);
    expect(wholeOf(b)).toEqual(before);
    const again = bring(b, a, path);
    expect([again.asked, again.changed]).toEqual([first.asked, false]);
    expect(wholeOf(b)).toEqual(before);
  });

  it("refuses an import that chose nothing, chose on another list, or was made before a change", () => {
    const { a, b } = pair();
    changeEach(a, "a");
    changeEach(b, "b");
    const input = requestTo(b, a, "bundle") as Parameters<typeof b.store.previewProjectDataImport>[0] & object;
    const preview = b.store.previewProjectDataImport(input);
    const choices = choicesOf(preview, "file")!;
    const importWith = (options: object) => () =>
      b.store.importProjectData({ ...input, ...options } as Parameters<typeof b.store.importProjectData>[0]);
    const before = wholeOf(b);
    expect(importWith({})).toThrow(expect.objectContaining({ code: "import_choices_required" }));
    expect(importWith({ choices: { ...choices, digest: "0".repeat(64) } })).toThrow(
      expect.objectContaining({ code: "import_plan_changed" }),
    );
    expect(importWith({ choices: { ...choices, rules: choices.rules.slice(1) } })).toThrow(
      expect.objectContaining({ code: "invalid_input" }),
    );
    expect(
      importWith({ choices: { ...choices, picks: [{ table: "knowledge", id: "not-listed", side: "file" }] } }),
    ).toThrow(expect.objectContaining({ code: "invalid_input" }));
    expect(wholeOf(b)).toEqual(before);

    b.store.updateKnowledge(
      { projectRoot: b.root, knowledgeId: oneId(b, "knowledge"), body: "Changed meanwhile." },
      "agent",
    );
    const changed = wholeOf(b);
    expect(importWith({ choices })).toThrow(expect.objectContaining({ code: "import_plan_changed" }));
    expect(importWith({ choices, expectedPlanDigest: preview.planDigest })).toThrow(
      expect.objectContaining({ code: "import_plan_changed" }),
    );
    expect(wholeOf(b)).toEqual(changed);
  });

  it.each(["merge", "newer-wins"] as const)(
    "lets a pick stand above the rule of its project and table: %s",
    (strategy) => {
      const { a, b } = pair();
      changeEach(a, "a");
      changeEach(b, "b");
      const [ofA, ofB] = [contentOf(a), contentOf(b)];
      const input = requestTo(b, a, path, strategy);
      const { preview } = previewWithDifferences(b.store, input);
      expect(preview.differences!.preselected).toBe(strategy === "merge" ? "undecided" : "newer");
      importChoosing(b.store, input, "local", [{ table: "knowledge", id: oneId(b, "knowledge"), side: "file" }]);
      expect(contentOf(b)).toEqual({ ...ofB, knowledge: ofA.knowledge });
    },
  );
});

/** Two computers with the same Sessions, each pair `[from, to]` of `linked` related; `B` has decided each itself. */
function linkedPair(
  path: ImportPath,
  titles: readonly string[],
  linked: ReadonlyArray<readonly [number, number]>,
  completedAt: (index: number) => number = () => START,
) {
  vi.useFakeTimers({ now: START, toFake: ["Date"] });
  const a = computer();
  a.store.updateProject(a.projectId, { status: "tracked" });
  const ids = titles.map((title, index) => {
    const result = a.store.finalizeSession({
      projectRoot: a.root,
      idempotencyKey: `linked-${index}`,
      title,
      summary: "A fictional summary.",
      completedAt: new Date(completedAt(index)).toISOString(),
      workSummary: { outcomes: ["The valve holds."], scope: ["src"], decisions: [], verification: [], nextSteps: [] },
    });
    if (result.outcome !== "finalized") throw new Error(result.outcome);
    return result.session.id;
  });
  const link = (on: Computer, from: number, to: number, relation: "continues" | "related") =>
    on.store.linkSessions({ sessionId: ids[from]!, relatedSessionId: ids[to]!, relation, linked: true }, "web");
  for (const [from, to] of linked) link(a, from, to, "related");
  const b = computer(a.projectId);
  bring(b, a, path);
  for (const [from, to] of linked) {
    link(b, from, to, "continues");
    link(b, from, to, "related");
  }
  return { a, b, ids, link };
}

const linkRows = (on: Computer, input: ReturnType<typeof requestTo>) =>
  previewWithDifferences(on.store, input).rows.filter(({ table }) => table === "session_links");

describe.each(IMPORT_PATHS)("a link nobody can order (%s)", (path) => {
  it.each([
    [0, 1],
    [1, 0],
  ] as const)("says who continues whom, and takes that direction: %i continues %i", (from, to) => {
    const { a, b, ids, link } = linkedPair(path, ["Fix the valve", "Fix the valve"], [[0, 1]]);
    link(a, from, to, "continues");
    const input = requestTo(b, a, path);
    link(a, to, from, "continues");
    const turned = requestTo(b, a, path);

    const [row] = linkRows(b, input);
    const [other] = linkRows(b, turned);
    expect(row!.link!.local).toMatchObject({ relation: "related", from: { id: ids[0] }, to: { id: ids[1] } });
    expect(row!.link!.file).toMatchObject({ relation: "continues", from: { id: ids[from] }, to: { id: ids[to] } });
    expect(other!.link!.file).toMatchObject({ relation: "continues", from: { id: ids[to] }, to: { id: ids[from] } });
    expect(row!.fields).not.toEqual(other!.fields);

    importChoosing(b.store, input, "file");
    expect(b.store.listSessionLinks({ sessionId: ids[from]! })).toMatchObject({
      items: [{ sessionId: ids[to], relation: "continues" }],
    });
    const again = importChoosing(b.store, input, "file");
    expect([again.asked, again.changed]).toEqual([[], false]);
  });

  it("names an end that is only archived here, and lists none for a link with an end the file alone has", () => {
    const { a, b, ids, link } = linkedPair(path, ["Fix the valve", "Seal → the pump"], [[0, 1]]);
    link(a, 0, 1, "continues");
    b.store.setSessionVoid({ sessionId: ids[1]!, voided: true, reason: "A duplicate." });
    const [row] = linkRows(b, requestTo(b, a, path));
    expect(row!.link!.file.to).toEqual({
      id: ids[1],
      title: "Seal → the pump",
      time: new Date(START).toISOString(),
    });

    // Deleted for good, the link goes with it: the file then brings both back, and nothing is left to choose.
    b.store.deleteSession(ids[1]!);
    expect(linkRows(b, requestTo(b, a, path))).toEqual([]);
  });

  it("marks works of one title and one minute with the shortest start of their ids that parts them all", () => {
    const linked = [
      [0, 1],
      [1, 2],
      [2, 3],
    ] as const;
    // The fourth was done an hour later, so its title and time are its own.
    const at = (index: number) => START + (index === 3 ? 3_600_000 : index * 1_000);
    const { a, b, ids, link } = linkedPair(path, Array<string>(4).fill("Fix the valve"), linked, at);
    for (const [from, to] of linked) link(a, from, to, "continues");
    const ends = new Map(
      linkRows(b, requestTo(b, a, path)).flatMap(({ link: copies }) =>
        [copies!.file.from, copies!.file.to].map((end) => [end.id, end] as const),
      ),
    );

    const alike = ids.slice(0, 3);
    const length = ends.get(alike[0]!)!.shortId!.length;
    expect(alike.map((id) => ends.get(id)!.shortId)).toEqual(alike.map((id) => id.slice(0, length)));
    expect(new Set(alike.map((id) => id.slice(0, length))).size).toBe(3);
    // No longer than it has to be, above the floor of four.
    expect(length === 4 || new Set(alike.map((id) => id.slice(0, length - 1))).size < 3).toBe(true);
    expect(ends.get(ids[3]!)).not.toHaveProperty("shortId");
  });

  it("judges one name over all the differences, not over the two ends of a row", () => {
    const linked = [
      [0, 2],
      [3, 1],
    ] as const;
    const { a, b, ids, link } = linkedPair(path, ["Twin", "Twin", "Pump", "Seal"], linked);
    for (const [from, to] of linked) link(a, from, to, "continues");
    const ends = linkRows(b, requestTo(b, a, path)).flatMap(({ link: copies }) => [copies!.file.from, copies!.file.to]);
    for (const twin of [ids[0]!, ids[1]!]) expect(ends.find(({ id }) => id === twin)).toHaveProperty("shortId");
    for (const other of [ids[2]!, ids[3]!]) expect(ends.find(({ id }) => id === other)).not.toHaveProperty("shortId");
  });

  it("reads the Sessions of a page once, however many links it lists", () => {
    const counted = (count: number) => {
      const titles = Array.from({ length: count + 1 }, (_, index) => `Work ${index}`);
      const linked = Array.from({ length: count }, (_, index) => [index, index + 1] as const);
      const { a, b, link } = linkedPair(path, titles, linked);
      for (const [from, to] of linked) link(a, from, to, "continues");
      const directory = makeTemporaryDirectory("wi-differences-");
      undo.push(() => rmSync(directory, { recursive: true, force: true }));
      const preview = b.store.previewProjectDataImport(
        requestTo(b, a, path) as Parameters<typeof b.store.previewProjectDataImport>[0],
        directory,
      );
      const spies = (["all", "get", "iterate", "run"] as const).map((name) => vi.spyOn(StatementSync.prototype, name));
      const page = b.store.listImportDifferences(directory, {
        options: { expectedPlanDigest: preview.planDigest },
      })!;
      const calls = spies.reduce((total, spy) => total + spy.mock.calls.length, 0);
      for (const spy of spies) spy.mockRestore();
      expect(page.items.filter((row) => row.link)).toHaveLength(count);
      return calls;
    };
    expect(counted(40)).toBe(counted(2));
  });
});

describe.each(IMPORT_PATHS)("two records of one name, in every list (%s)", (path) => {
  it("marks every row, and apart from each other two of one kind and name", () => {
    const { a, b } = pair();
    // A second of each: the same drawing, evidence and knowledge on the other Session, which also gets the first title.
    const [first, second] = a.db
      .prepare("SELECT id FROM sessions ORDER BY title")
      .all()
      .map(({ id }) => String(id));
    a.store.updateSessionTitle({ sessionId: second!, title: "Session one" });
    a.store.attachEvidence({ sessionId: second!, kind: "test", reference: "run", summary: "Passed." });
    a.store.attachDiagram({
      sessionId: second!,
      idempotencyKey: "apart-2",
      kind: "architecture",
      formatVersion: 1,
      title: "Valve apart",
      source: drawing("Valve"),
    });
    a.store.recordKnowledge(
      { projectRoot: a.root, idempotencyKey: "k2", kind: "gotcha", title: "Rule", body: "Dry." },
      "agent",
    );
    bring(b, a, path);
    const each = (on: Computer, word: string) => {
      for (const id of [first!, second!]) on.store.updateSessionTitle({ sessionId: id, title: `Title ${word}` });
      for (const { id } of on.db.prepare("SELECT id FROM evidence").all()) {
        on.store.setEvidenceVoid({ evidenceId: String(id), voided: true, reason: `Reason ${word}.` });
      }
      for (const { id } of on.db.prepare("SELECT id FROM session_diagrams WHERE title = 'Valve apart'").all()) {
        on.store.setDiagramVoid({ diagramId: String(id), voided: true, reason: `Reason ${word}.` });
      }
      for (const { id } of on.db.prepare("SELECT id FROM knowledge").all()) {
        on.store.updateKnowledge({ projectRoot: on.root, knowledgeId: String(id), body: `Body ${word}.` }, "agent");
      }
    };
    each(a, "a");
    each(b, "b");
    // The local names and times are what is judged: give both Sessions one title here.
    for (const id of [first!, second!]) b.store.updateSessionTitle({ sessionId: id, title: "Same title" });

    const { rows } = previewWithDifferences(b.store, requestTo(b, a, path));
    for (const table of ["sessions", "evidence", "session_diagrams", "knowledge"] as const) {
      const listed = rows.filter(
        (row) => row.table === table && (table !== "session_diagrams" || row.name === "Valve apart"),
      );
      expect(listed.length, table).toBeGreaterThanOrEqual(2);
      const shown = listed.map(({ name, mark }) => JSON.stringify([name, mark!.time?.slice(0, 16), mark!.shortId]));
      expect(new Set(shown).size, table).toBe(listed.length);
    }
    for (const row of rows) expect(Boolean(row.mark) !== Boolean(row.link), row.table).toBe(true);
  });
});
