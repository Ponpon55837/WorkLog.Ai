// Which copy of a row an import keeps is decided by the counts of its changes (`vv`, #659) and by nothing else. The
// truth here is the set of changes each copy was made with, which the product never sees; the clocks disagree.
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  VERSIONED_TABLES,
  type ProjectDataExport,
  type ProjectDataImportStrategy,
  type VersionedTable,
} from "../../packages/core/src/index.js";
import { canonicalizeProjectRoot } from "../../packages/project-policy/src/index.js";
import { PROJECT_DATA_FIELDS } from "../../packages/storage/src/project-data-fields.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { IMPORT_PATHS, importInputThrough, importThrough, type ImportPath } from "../helpers/import-paths.js";
import { observeReads } from "../helpers/observe-reads.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const WITH_TOKEN = `Dry. token=gh${""}p_0123456789abcdefghijABCDEFGHIJ012345`;
const START = Date.parse("2026-03-02T09:00:00.000Z");
const TABLES = [
  "sessions",
  "evidence",
  "knowledge",
  "session_decisions",
  "session_diagrams",
  "outstanding_items",
] as const;
/** What is taken or kept as one: a diagram the Session was completed with goes with the Session. */
const WHOLES = TABLES.filter((table) => table !== "session_diagrams");
const DIAGRAM = JSON.stringify({ version: 1, nodes: [{ id: "valve", label: "Valve" }], edges: [] });

const undo: Array<() => void> = [];
afterEach(() => {
  vi.useRealTimers();
  for (const step of undo.splice(0).reverse()) step();
});

function machine(projectId?: string) {
  const directory = makeTemporaryDirectory("wi-by-version-");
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
type Machine = ReturnType<typeof machine>;

/** One row in each table a person changes by itself. */
function first(): Machine {
  const m = machine();
  m.store.updateProject(m.projectId, { status: "tracked" });
  const result = m.store.finalizeSession({
    projectRoot: m.root,
    idempotencyKey: "one",
    title: "Title 0",
    summary: "A fictional summary.",
    workSummary: {
      outcomes: ["The valve holds."],
      scope: ["src"],
      decisions: [{ text: "Keep it dry.", origin: "agent_autonomous" }],
      verification: ["Checked."],
      nextSteps: ["Measure the valve."],
    },
    diagrams: [{ kind: "architecture", formatVersion: 1, title: "Valve", source: DIAGRAM }],
    changedFiles: ["src/valve.ts"],
    verification: { status: "passed" },
  });
  if (result.outcome !== "finalized") throw new Error(result.outcome);
  m.store.attachEvidence({ sessionId: result.session.id, kind: "test", reference: "run", summary: "Passed." });
  m.store.recordKnowledge(
    { projectRoot: m.root, idempotencyKey: "k", kind: "gotcha", title: "Title 0", body: "Dry." },
    "agent",
  );
  for (const table of TABLES) expect(m.db.prepare(`SELECT count(*) AS n FROM ${table}`).get(), table).toEqual({ n: 1 });
  return m;
}

const fileOf = (from: Machine) => from.store.exportProjectData({ projectIds: [from.projectId] });

function bring(
  to: Machine,
  from: Machine,
  path: ImportPath,
  {
    bundle = fileOf(from),
    strategy = "newer-wins",
  }: { bundle?: ProjectDataExport; strategy?: ProjectDataImportStrategy } = {},
) {
  const remap = [{ from: canonicalizeProjectRoot(from.root), to: canonicalizeProjectRoot(to.root) }];
  const result = importThrough(path, to.store, bundle, { remap, strategy });
  to.store.updateProject(to.projectId, { status: "tracked" });
  return result;
}

const idOf = (m: Machine, table: VersionedTable) => String(m.db.prepare(`SELECT id FROM ${table}`).get()!.id);

/** What each whole says: the content of its rows, and whether they are in each state kept as a time. */
function saidBy(m: Machine): Record<string, string> {
  const { session_diagrams: diagram, ...said } = Object.fromEntries(
    TABLES.map((table) => {
      const row = m.db.prepare(`SELECT * FROM ${table}`).get()!;
      const fields: Readonly<Record<string, unknown>> = PROJECT_DATA_FIELDS[table];
      return [
        table,
        JSON.stringify(
          Object.keys(fields).flatMap((column): unknown[] => {
            // Each computer addresses an imported Session its own way.
            if (column === "idempotency_key") return [];
            if (fields[column] === "content") return [[column, row[column]]];
            return fields[column] === "state" ? [[column, row[column] !== null]] : [];
          }),
        ),
      ];
    }),
  );
  return { ...said, sessions: `${said.sessions}${diagram}` };
}

/** A change of one row to one of few values, so that two computers at times change it to the same. */
const CHANGES: Record<(typeof TABLES)[number], (m: Machine, pick: number) => unknown> = {
  sessions: (m, pick) => m.store.updateSessionTitle({ sessionId: idOf(m, "sessions"), title: `Title ${pick}` }),
  evidence: (m, pick) =>
    m.store.setEvidenceVoid({ evidenceId: idOf(m, "evidence"), voided: pick > 0, reason: `Reason ${pick}.` }),
  knowledge: (m, pick) =>
    m.store.updateKnowledge(
      { projectRoot: m.root, knowledgeId: idOf(m, "knowledge"), title: `Title ${pick}` },
      "agent",
    ),
  session_decisions: (m, pick) =>
    m.store.reviewSessionDecision({
      decisionId: idOf(m, "session_decisions"),
      projectRoot: m.root,
      reviewStatus: (["confirmed", "rejected", "confirmed"] as const)[pick]!,
    }),
  session_diagrams: (m, pick) =>
    m.store.setDiagramVoid({ diagramId: idOf(m, "session_diagrams"), voided: pick > 0, reason: `Reason ${pick}.` }),
  outstanding_items: (m, pick) =>
    m.store.updateOutstandingItemStatus(
      idOf(m, "outstanding_items"),
      (["pending", "completed", "not_needed"] as const)[pick]!,
      "web",
    ),
};

function randomOf(seed: number): (below: number) => number {
  let state = seed;
  return (below) => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) & 0x7fffffff;
    return (state >> 8) % below;
  };
}

type History = ReadonlySet<number>;
const covers = (one: History, other: History) => [...other].every((change) => one.has(change));

/** Imports `from` into `to` and holds the result to what the histories of the two copies prove. */
function exchange(to: Machine, from: Machine, path: ImportPath, histories: Map<Machine, Map<string, History>>) {
  const [file, here] = [saidBy(from), saidBy(to)];
  const result = bring(to, from, path);
  const listed = Object.fromEntries(result.asked.map(({ table, origin }) => [table, origin]));
  const expected = WHOLES.map((table) => {
    const [theirs, ours] = [histories.get(from)!.get(table)!, histories.get(to)!.get(table)!];
    const take = file[table] !== here[table] && covers(theirs, ours);
    if (file[table] === here[table] || take) histories.get(to)!.set(table, new Set([...theirs, ...ours]));
    const asked = file[table] !== here[table] && !take && !covers(ours, theirs);
    return [table, take ? file[table] : here[table], asked ? "both_changed" : undefined];
  });
  const after = saidBy(to);
  expect(WHOLES.map((table) => [table, after[table], listed[table]])).toEqual(expected);
  expect(listed).not.toHaveProperty("session_diagrams");
  const again = bring(to, from, path);
  expect(again.changed, "the same file again").toBe(false);
  expect([again.asked, again.conflictDetails]).toEqual([result.asked, result.conflictDetails]);
}

describe.each(IMPORT_PATHS)("an import by the counts of changes (%s)", (path) => {
  it.each([
    [2, 1],
    [2, 2],
    [3, 3],
    [3, 4],
  ])(
    "keeps what the histories prove: %i computers, seed %i",
    (count, seed) => {
      vi.useFakeTimers({ now: START, toFake: ["Date"] });
      const random = randomOf(seed);
      const origin = first();
      const machines = [origin];
      while (machines.length < count) {
        const next = machine(origin.projectId);
        bring(next, origin, path);
        machines.push(next);
      }
      const histories = new Map(
        machines.map((m) => [m, new Map(WHOLES.map((table) => [table as string, new Set([0]) as History]))]),
      );
      let changes = 0;
      let exchanges = 0;
      for (let step = 0; step < 45; step += 1) {
        // Each computer's clock is its own: a later change can carry an earlier time.
        vi.setSystemTime(START + 86_400_000 + random(50) * 60_000);
        const index = random(count);
        const m = machines[index]!;
        if (random(3) === 0) {
          exchange(m, machines[(index + 1 + random(count - 1)) % count]!, path, histories);
          exchanges += 1;
          continue;
        }
        const before = saidBy(m);
        CHANGES[TABLES[random(TABLES.length)]!](m, random(3));
        const after = saidBy(m);
        for (const table of WHOLES) {
          if (before[table] === after[table]) continue;
          changes += 1;
          histories.get(m)!.set(table, new Set([...histories.get(m)!.get(table)!, changes]));
        }
      }
      expect([changes > 10, exchanges > 5]).toEqual([true, true]);
    },
    60_000,
  );

  it("asks about rows of a file without counts that differ, says which copy is dated later, and not about the rest", () => {
    vi.useFakeTimers({ now: START, toFake: ["Date"] });
    const a = first();
    const b = machine(a.projectId);
    bring(b, a, path);
    vi.setSystemTime(START + 60_000);
    CHANGES.sessions(a, 1);
    CHANGES.evidence(b, 1);
    vi.setSystemTime(START + 120_000);
    CHANGES.knowledge(b, 2);
    for (const m of [a, b]) CHANGES.outstanding_items(m, 1);
    const bundle = fileOf(a);
    for (const table of VERSIONED_TABLES) for (const row of bundle.tables[table]!) delete row.vv;
    const before = saidBy(b);
    const { asked } = bring(b, a, path, { bundle });
    expect(asked.map(({ table, origin, newer }) => [table, origin, newer])).toEqual([
      ["sessions", "order_unknown", "file"],
      ["evidence", "order_unknown", "local"],
      ["knowledge", "order_unknown", "local"],
    ]);
    expect(saidBy(b)).toEqual(before);
    expect(bring(b, a, path, { bundle })).toMatchObject({ changed: false, asked });
  });

  it.each(["the rejection", "the correction"])(
    "tells of a decision rejected on one computer and given another source on the other, %s taken first",
    (order) => {
      const c = first();
      const o = machine(c.projectId);
      bring(o, c, path);
      const decision = (m: Machine) => m.db.prepare("SELECT origin, review_status FROM session_decisions").get();
      CHANGES.session_decisions(c, 1);
      o.store.updateSessionWorkSummary(
        {
          sessionId: idOf(o, "sessions"),
          idempotencyKey: "source",
          mode: "patch",
          workSummary: { decisions: [{ text: "Keep it dry.", origin: "user_requested" }] },
        },
        "web",
      );
      const [rejected, corrected] = [decision(c), decision(o)];
      expect(rejected).toMatchObject({ origin: "agent_autonomous", review_status: "rejected" });
      expect(corrected).toMatchObject({ origin: "user_requested" });

      const [last, early] = order === "the rejection" ? [c, o] : [o, c];
      const turns = [
        [early, last],
        [last, early],
      ] as const;
      for (const [to, from] of [...turns, ...turns]) {
        const { asked } = bring(to, from, path);
        expect(asked).toContainEqual(expect.objectContaining({ table: "session_decisions", origin: "both_changed" }));
      }
      // Who made it is what the newer Session says; the review is what was asked about.
      expect([decision(c), decision(o)]).toEqual([{ ...rejected, origin: "user_requested" }, corrected]);
    },
  );

  it("compares many rows with as many statements as few, beside one look for the key of each row it takes or offers", () => {
    const statementsFor = (items: number) => {
      const a = first();
      const keys = Array.from({ length: items }, (_, n) => `more-${n}`);
      for (const idempotencyKey of keys) {
        a.store.recordKnowledge(
          { projectRoot: a.root, idempotencyKey, kind: "gotcha", title: "More", body: "Dry." },
          "agent",
        );
      }
      const b = machine(a.projectId);
      bring(b, a, path);
      for (const m of [a, b]) {
        const rows = m.db.prepare("SELECT id FROM knowledge ORDER BY id").all();
        // A third changed on both computers, a third on one, the rest alike.
        rows.forEach(({ id }, n) => {
          if (n % 3 === 0 || (n % 3 === 1 && m === a)) {
            m.store.updateKnowledge(
              { projectRoot: m.root, knowledgeId: String(id), body: `Changed on ${m.root}.` },
              "agent",
            );
          }
        });
      }
      const remap = [{ from: canonicalizeProjectRoot(a.root), to: canonicalizeProjectRoot(b.root) }];
      const input = importInputThrough(path, fileOf(a), { remap, strategy: "newer-wins" });
      const { result, reads } = observeReads(b.db, () => b.store.previewProjectDataImport(input));
      const offered = Math.ceil((items + 1) / 3);
      expect(result.differences?.groups).toMatchObject([{ table: "knowledge", count: offered }]);
      const compared = reads.filter(({ sql }) => !sql.endsWith("idempotency_key = +?"));
      expect(reads.length - compared.length).toBe(result.updates.knowledge! + offered);
      return compared.map(({ sql }) => sql);
    };
    expect(statementsFor(29)).toEqual(statementsFor(5));
  });

  it("does not take a newer copy with text that is masked here, and says so", () => {
    const a = first();
    const b = machine(a.projectId);
    bring(b, a, path);
    CHANGES.knowledge(a, 1);
    const bundle = fileOf(a);
    bundle.tables.knowledge![0]!.body = WITH_TOKEN;
    const before = saidBy(b);
    for (const _again of [1, 2]) {
      const { conflictDetails } = bring(b, a, path, { bundle });
      expect(conflictDetails).toMatchObject([{ table: "knowledge", category: "blocked" }]);
      expect(saidBy(b)).toEqual(before);
    }
  });

  it("keeps the counts of a new row it masks: a mask is nobody's change", () => {
    const a = first();
    const b = machine(a.projectId);
    const bundle = fileOf(a);
    bundle.tables.knowledge![0]!.body = WITH_TOKEN;
    const version = (m: Machine) => JSON.parse(String(m.db.prepare("SELECT vv FROM knowledge").get()!.vv)) as object;
    bring(b, a, path, { bundle });
    expect(version(b)).toEqual(version(a));
    const stored = version(b);
    expect(bring(b, a, path, { bundle }).changed).toBe(false);
    expect(version(b)).toEqual(stored);
  });

  it("takes no count of a row that is alike only once masked, so an edit here is still asked about there", () => {
    const a = first();
    const b = machine(a.projectId);
    const bundle = fileOf(a);
    bundle.tables.knowledge![0]!.body = WITH_TOKEN;
    bring(b, a, path, { bundle });
    const version = () => b.db.prepare("SELECT vv FROM knowledge").get()!.vv;
    const stored = version();
    CHANGES.knowledge(a, 1);
    const later = fileOf(a);
    for (const column of ["title", "body"]) {
      later.tables.knowledge![0]![column] = bundle.tables.knowledge![0]![column]!;
    }
    expect(later.tables.knowledge![0]!.vv).not.toBe(stored);
    expect(bring(b, a, path, { bundle: later }).conflictDetails).toEqual([]);
    expect(version()).toBe(stored);
  });

  it("adds only what is new under merge: the newer copy is reported, the older one is not", () => {
    const a = first();
    const b = machine(a.projectId);
    bring(b, a, path);
    CHANGES.sessions(a, 1);
    CHANGES.knowledge(b, 1);
    const before = saidBy(b);
    const { conflictDetails } = bring(b, a, path, { strategy: "merge" });
    expect(conflictDetails.map(({ table, category }) => [table, category])).toEqual([["sessions", "newer_content"]]);
    expect(saidBy(b)).toEqual(before);
    // The first import brought the notes of the other computer's changes, which are only ever added.
    expect(bring(b, a, path, { strategy: "merge" })).toMatchObject({ changed: false, conflictDetails });
  });
});
