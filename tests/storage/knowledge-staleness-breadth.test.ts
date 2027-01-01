import { rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FinalizeSessionInput } from "../../packages/core/src/index.js";
import {
  MAX_STORED_CHANGED_FILES_JSON_BYTES,
  setAppliesToBudgetProbe,
  type AppliesToBudget,
} from "../../packages/storage/src/applies-to-match.js";
import {
  BREADTH_SCAN_LIMIT,
  BROAD_APPLIES_TO_SHARE,
  MIN_BREADTH_SESSIONS,
  scanAppliesToBreadth,
} from "../../packages/storage/src/knowledge-breadth.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { openedKnowledge } from "../helpers/opened-knowledge.js";
import { isStampColumn } from "../helpers/stamp-invariant.js";
import { buildProjections } from "../helpers/build-projections.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

// Later Sessions listing more than 20 files only count toward broadChangesSince; breadth is the share of the project's
// newest 200 Sessions with 1-20 files that touch appliesTo.
const stores: WorkIntelligenceStore[] = [];
const tempDirs: string[] = [];

afterEach(() => {
  setAppliesToBudgetProbe(undefined);
  vi.useRealTimers();
  for (const store of stores.splice(0)) store.close();
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function setup() {
  const root = makeTemporaryDirectory("work-intelligence-staleness-breadth-");
  tempDirs.push(root);
  const databasePath = join(root, "breadth.sqlite");
  const store = new WorkIntelligenceStore(databasePath);
  buildProjections(store);
  stores.push(store);
  const project = store.addProject("Meadow", root);
  store.updateProject(project.id, { status: "tracked" });
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2030, 0, 1));
  const tick = () => vi.setSystemTime(Date.now() + 60_000);
  const finalize = (key: string, changedFiles: string[], overrides: Partial<FinalizeSessionInput> = {}) => {
    tick();
    const result = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: key,
      title: `Session ${key}`,
      summary: `${key} summary.`,
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
      changedFiles,
      verification: { status: "passed" },
      ...overrides,
    });
    if (result.outcome !== "finalized") throw new Error("Expected finalize");
    return result;
  };
  const wide = (key: string, touching: string): string[] => [
    touching,
    ...Array.from({ length: 24 }, (_, index) => `vendor/${key}/file-${index}.ts`),
  ];
  const record = (key: string, appliesTo: string[]) => {
    tick();
    const result = store.recordKnowledge(
      {
        projectRoot: root,
        idempotencyKey: key,
        kind: "gotcha",
        title: `Clover ${key}`,
        body: "Mow before the seed heads open.",
        appliesTo,
      },
      "agent",
    );
    if (result.outcome !== "knowledge_recorded") throw new Error("Expected Knowledge");
    return result;
  };
  const read = (id: string) => openedKnowledge(store, root, id);
  const insertRaw = (rows: Array<{ id: string; changedFilesJson: string; completedAt: string }>) => {
    const template = finalize("template", ["template.ts"], { completedAt: "2029-01-01T00:00:00.000Z" });
    const db = new DatabaseSync(databasePath);
    try {
      const source = db.prepare("SELECT * FROM sessions WHERE id = ?").get(template.session.id) as Record<
        string,
        unknown
      >;
      const columns = Object.keys(source).filter((column) => !isStampColumn(column));
      const insert = db.prepare(
        `INSERT INTO sessions (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
      );
      db.exec("BEGIN");
      for (const row of rows) {
        const copy = {
          ...source,
          id: row.id,
          idempotency_key: row.id,
          completed_at: row.completedAt,
          changed_files_json: row.changedFilesJson,
        };
        insert.run(...(columns.map((column) => copy[column as keyof typeof copy]) as Array<string | number | null>));
      }
      db.exec("COMMIT");
    } finally {
      db.close();
    }
  };
  return { root, store, project, databasePath, finalize, wide, record, read, insertRaw, tick };
}

describe("broad Sessions in the staleness check", () => {
  it("counts a Session with more than 20 files without setting possiblyStale", () => {
    const { finalize, wide, record, read } = setup();
    const knowledge = record("only-broad", ["src/field/**"]).knowledge;
    finalize("bulk", wide("bulk", "src/field/a.ts"));

    const item = read(knowledge.id);
    expect(item.possiblyStale).toBeUndefined();
    expect(item.broadChangesSince).toBe(1);
  });

  it("treats exactly 20 files as focused and 21 as broad", () => {
    const { finalize, record, read } = setup();
    const knowledge = record("edge", ["src/field/**"]).knowledge;
    const files = (count: number) => [
      "src/field/a.ts",
      ...Array.from({ length: count - 1 }, (_, index) => `other/${index}.ts`),
    ];
    const twenty = finalize("twenty", files(20));
    expect(read(knowledge.id).possiblyStale).toMatchObject({ sessionId: twenty.session.id, sessionCount: 1 });
    expect(read(knowledge.id).broadChangesSince).toBeUndefined();
    finalize("twenty-one", files(21));
    expect(read(knowledge.id).possiblyStale).toMatchObject({ sessionCount: 1 });
    expect(read(knowledge.id).broadChangesSince).toBe(1);
  });

  it("reports the newest focused Session and counts only focused ones in sessionCount, whatever the order", () => {
    const { finalize, wide, record, read } = setup();
    const knowledge = record("mixed", ["src/field/**"]).knowledge;
    finalize("bulk-first", wide("first", "src/field/a.ts"));
    finalize("focused", ["src/field/b.ts"]);
    const newest = finalize("focused-again", ["src/field/d.ts"]);
    finalize("bulk-second", wide("second", "src/field/c.ts"));

    const item = read(knowledge.id);
    expect(item.possiblyStale).toMatchObject({
      sessionId: newest.session.id,
      sessionTitle: "Session focused-again",
      paths: ["src/field/d.ts"],
      sessionCount: 2,
    });
    expect(item.broadChangesSince).toBe(2);
  });

  it("does not count the Knowledge's own Session or its last confirming Session as broad", () => {
    const { store, root, finalize, wide, tick, read } = setup();
    const source = finalize("source", ["src/field/source.ts"]);
    tick();
    const recorded = store.recordKnowledge(
      {
        projectRoot: root,
        idempotencyKey: "from-session",
        kind: "gotcha",
        title: "From a Session",
        body: "Mow early.",
        sessionId: source.session.id,
        appliesTo: ["src/field/**"],
      },
      "agent",
    );
    if (recorded.outcome !== "knowledge_recorded") throw new Error("Expected Knowledge");
    const confirming = finalize("confirming", wide("confirming", "src/field/c.ts"), {
      appliedKnowledgeIds: [recorded.knowledge.id],
    });
    expect(confirming.session.id).toBeTruthy();
    const item = read(recorded.knowledge.id);
    expect(item.possiblyStale).toBeUndefined();
    expect(item.broadChangesSince).toBeUndefined();

    finalize("later-bulk", wide("later", "src/field/d.ts"));
    expect(read(recorded.knowledge.id).broadChangesSince).toBe(1);
  });

  it("measures breadth over the project's Sessions with 1-20 files and marks a wide appliesTo broad_applies_to", () => {
    const { finalize, wide, record, read } = setup();
    const knowledge = record("wide", ["src/field/**"]).knowledge;
    // 12 comparable Sessions after it, 3 of which touch appliesTo (25%); broad Sessions and empty ones are not compared.
    finalize("t1", ["src/field/a.ts"]);
    finalize("t2", ["src/field/b.ts"]);
    finalize("t3", ["src/field/c.ts", "docs/c.md"]);
    for (let index = 0; index < 9; index += 1) finalize(`other-${index}`, [`docs/${index}.md`]);
    finalize("bulk", wide("bulk", "docs/bulk.md"));
    finalize("no-files", []);

    const item = read(knowledge.id);
    expect(item.possiblyStale).toMatchObject({
      sessionCount: 3,
      reason: "broad_applies_to",
      appliesToBreadth: { share: 0.25, sessions: 12, windowLimit: BREADTH_SCAN_LIMIT },
    });
    expect(item.broadChangesSince).toBeUndefined();
    expect(0.25).toBeGreaterThan(BROAD_APPLIES_TO_SHARE);
    expect(12).toBeGreaterThanOrEqual(MIN_BREADTH_SESSIONS);
  });

  it("keeps applies_to_changed when the share is high but the sample is too small, or the share is low", () => {
    const small = setup();
    const few = small.record("few", ["src/field/**"]).knowledge;
    small.finalize("t1", ["src/field/a.ts"]);
    small.finalize("t2", ["src/field/b.ts"]);
    small.finalize("t3", ["docs/c.md"]);
    expect(small.read(few.id).possiblyStale).toMatchObject({
      reason: "applies_to_changed",
      appliesToBreadth: { share: 0.667, sessions: 3, windowLimit: BREADTH_SCAN_LIMIT },
    });

    const narrow = setup();
    const one = narrow.record("one", ["src/field/**"]).knowledge;
    narrow.finalize("t1", ["src/field/a.ts"]);
    for (let index = 0; index < 11; index += 1) narrow.finalize(`other-${index}`, [`docs/${index}.md`]);
    // 1 of 12 (8.3%) is under the threshold even with a sample large enough to count.
    expect(narrow.read(one.id).possiblyStale).toMatchObject({
      reason: "applies_to_changed",
      appliesToBreadth: { share: 0.083, sessions: 12, windowLimit: BREADTH_SCAN_LIMIT },
    });
  });

  it("starts from the later of creation and last confirmation", () => {
    const { store, root, finalize, record, read } = setup();
    const knowledge = record("baseline", ["src/field/**"]).knowledge;
    const before = finalize("before", ["src/field/a.ts"]);
    expect(read(knowledge.id).possiblyStale).toMatchObject({ sessionId: before.session.id });
    store.finalizeSession({
      projectRoot: root,
      idempotencyKey: "early-confirm",
      title: "Backfilled",
      summary: "Backfilled.",
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
      changedFiles: [],
      verification: { status: "passed" },
      completedAt: "2029-12-31T00:00:00.000Z",
      appliedKnowledgeIds: [knowledge.id],
    });
    const item = read(knowledge.id);
    expect(item.lastConfirmedAt).toBe("2029-12-31T00:00:00.000Z");
    expect(item.possiblyStale).toMatchObject({ sessionId: before.session.id, sessionCount: 1 });
  });

  it("follows every write, and drops both signals when the record is confirmed", () => {
    const { store, root, finalize, wide, record, read, tick } = setup();
    const knowledge = record("cached", ["src/field/**"]).knowledge;
    finalize("bulk", wide("bulk", "src/field/a.ts"));
    expect(read(knowledge.id).broadChangesSince).toBe(1);
    expect(read(knowledge.id)).toMatchObject({ broadChangesSince: 1 });
    expect(read(knowledge.id).possiblyStale).toBeUndefined();

    finalize("bulk-2", wide("bulk-2", "src/field/b.ts"));
    expect(read(knowledge.id).broadChangesSince).toBe(2);
    const focused = finalize("focused", ["src/field/c.ts"]);
    expect(read(knowledge.id)).toMatchObject({
      broadChangesSince: 2,
      possiblyStale: { sessionId: focused.session.id, sessionCount: 1 },
    });
    expect(read(knowledge.id)).toMatchObject({ broadChangesSince: 2, possiblyStale: { sessionCount: 1 } });

    tick();
    store.updateKnowledge({ projectRoot: root, knowledgeId: knowledge.id, confirm: true }, "agent");
    const confirmed = read(knowledge.id);
    expect(confirmed.possiblyStale).toBeUndefined();
    expect(confirmed.broadChangesSince).toBeUndefined();
  });
});

describe("project-wide breadth of a possibly stale Knowledge", () => {
  const writeTimeBreadth = (
    context: { root: string; databasePath: string; project: { id: string } },
    appliesTo: string[],
  ) => {
    const db = new DatabaseSync(context.databasePath);
    try {
      return scanAppliesToBreadth(db, context.project.id, { name: "Meadow", rootPath: context.root }, appliesTo);
    } finally {
      db.close();
    }
  };

  it("calls a wide appliesTo broad right after it was recorded, when only a few Sessions came after", () => {
    const context = setup();
    for (let index = 0; index < 12; index += 1) {
      context.finalize(`old-${index}`, [index < 10 ? `src/field/${index}.ts` : `docs/${index}.md`]);
    }
    const knowledge = context.record("fresh-wide", ["src/**"]).knowledge;
    context.finalize("later-1", ["src/field/a.ts"]);
    context.finalize("later-2", ["src/field/b.ts"]);
    context.finalize("later-3", ["docs/c.md"]);

    const item = context.read(knowledge.id);
    expect(item.possiblyStale).toMatchObject({
      sessionCount: 2,
      reason: "broad_applies_to",
      appliesToBreadth: { share: 0.8, sessions: 15, windowLimit: BREADTH_SCAN_LIMIT },
    });
    const scan = writeTimeBreadth(context, ["src/**"]);
    expect(scan.breadth).toMatchObject({ share: 0.8, sessions: 15 });
    expect(item.possiblyStale!.appliesToBreadth).toEqual({
      share: scan.breadth!.share,
      sessions: scan.breadth!.sessions,
      windowLimit: scan.breadth!.windowLimit,
    });
    expect(scan.broad).toBe(true);
  });

  it("keeps applies_to_changed for a narrow appliesTo touched by one later Session", () => {
    const context = setup();
    for (let index = 0; index < 12; index += 1) context.finalize(`old-${index}`, [`src/field/${index}.ts`]);
    const knowledge = context.record("fresh-narrow", ["lib/narrow.ts"]).knowledge;
    context.finalize("later-1", ["lib/narrow.ts"]);
    context.finalize("later-2", ["src/field/z.ts"]);

    expect(context.read(knowledge.id).possiblyStale).toMatchObject({
      sessionCount: 1,
      reason: "applies_to_changed",
      appliesToBreadth: { share: 0.071, sessions: 14, windowLimit: BREADTH_SCAN_LIMIT },
    });
  });

  it("measures over exactly the newest 200 focused Sessions", () => {
    const context = setup();
    const total = BREADTH_SCAN_LIMIT + 30;
    // 230 older Sessions (the template makes one more): the oldest ten and indexes 100-119 touch src/. Only the
    // second group is inside the newest 200.
    context.insertRaw(
      Array.from({ length: total }, (_, index) => ({
        id: `older-${index}`,
        changedFilesJson: JSON.stringify([
          index < 10 || (index >= 100 && index < 120) ? "src/a.ts" : `docs/${index}.md`,
        ]),
        completedAt: new Date(Date.UTC(2029, 5, 1) + index * 1000).toISOString(),
      })),
    );
    const knowledge = context.record("window", ["src/**"]).knowledge;
    context.finalize("later-1", ["src/b.ts"]);
    context.finalize("later-2", ["src/c.ts"]);

    const item = context.read(knowledge.id);
    expect(item.possiblyStale).toMatchObject({
      sessionCount: 2,
      reason: "applies_to_changed",
      appliesToBreadth: { share: 0.11, sessions: BREADTH_SCAN_LIMIT, windowLimit: BREADTH_SCAN_LIMIT },
    });
    expect(writeTimeBreadth(context, ["src/**"]).breadth).toMatchObject({ share: 0.11, sessions: BREADTH_SCAN_LIMIT });
  });

  it("counts all 201 later Sessions beside a share of the newest 200, and says 200 on read and write alike", () => {
    const context = setup();
    const knowledge = context.record("later-201", ["src/**"]).knowledge;
    const later = BREADTH_SCAN_LIMIT + 1;
    context.insertRaw(
      Array.from({ length: later }, (_, index) => ({
        id: `later-${index}`,
        changedFilesJson: JSON.stringify(["src/a.ts"]),
        completedAt: new Date(Date.UTC(2030, 5, 1) + index * 1000).toISOString(),
      })),
    );
    buildProjections(context.store);

    const stale = context.read(knowledge.id).possiblyStale!;
    const breadth = { share: 1, sessions: 200, windowLimit: 200 };
    expect(stale.appliesToBreadth).toEqual(breadth);
    expect(stale.sessionCount).toBe(201);
    expect(stale.directSessions! + stale.areaSessions!).toBe(201);
    expect(context.record("written-after", ["src/**"]).appliesToBreadth).toEqual({ ...breadth, broad: true });
  });

  it("does not load older broad Sessions: they do not change the result", () => {
    const withoutBroad = setup();
    const withBroad = setup();
    const oversized = JSON.stringify(Array.from({ length: 2 }, () => "x".repeat(MAX_STORED_CHANGED_FILES_JSON_BYTES)));
    withBroad.insertRaw([
      ...Array.from({ length: 30 }, (_, index) => ({
        id: `bulk-${index}`,
        changedFilesJson: JSON.stringify(
          Array.from({ length: 25 }, (_, file) => (file === 0 ? "src/a.ts" : `v/${index}/${file}.ts`)),
        ),
        completedAt: new Date(Date.UTC(2029, 5, 1) + index * 1000).toISOString(),
      })),
      { id: "bulk-oversized", changedFilesJson: oversized, completedAt: "2029-06-02T00:00:00.000Z" },
    ]);
    const results = [withoutBroad, withBroad].map((context) => {
      for (let index = 0; index < 12; index += 1) {
        context.finalize(`old-${index}`, [index < 3 ? `src/field/${index}.ts` : `docs/${index}.md`]);
      }
      const knowledge = context.record("broad-older", ["src/**"]).knowledge;
      context.finalize("later-1", ["src/field/z.ts"]);
      return context.read(knowledge.id);
    });
    expect(results[1]!.broadChangesSince).toBeUndefined();
    // Four of 14: the 12 older and the later Session, plus the one focused template Session insertRaw copies; none of
    // the 31 broad rows count. The plain project has the same Sessions without the template and the broad rows.
    expect(results[1]!.possiblyStale).toMatchObject({
      sessionCount: 1,
      appliesToBreadth: { share: 0.286, sessions: 14, windowLimit: BREADTH_SCAN_LIMIT },
    });
    expect(results[0]!.possiblyStale).toMatchObject({
      sessionCount: 1,
      appliesToBreadth: { share: 0.308, sessions: 13, windowLimit: BREADTH_SCAN_LIMIT },
    });
  });
});

describe("appliesTo breadth when Knowledge is written", () => {
  it("warns when appliesTo touches more than the threshold of a large enough sample", () => {
    const { finalize, record } = setup();
    for (let index = 0; index < 12; index += 1) {
      finalize(`s${index}`, index < 6 ? [`src/field/${index}.ts`] : [`docs/${index}.md`]);
    }
    const result = record("broad", ["src/**"]);
    expect(result.appliesToBreadth).toEqual({ share: 0.5, sessions: 12, windowLimit: BREADTH_SCAN_LIMIT, broad: true });
    expect(result.warnings).toEqual([expect.stringContaining("touches 50% of this project's newest Sessions")]);
    expect(result.warnings![0]).toContain("Narrow it to the specific files or subdirectories");
  });

  it("reports the share without a warning for a narrow appliesTo or a small sample", () => {
    const { finalize, record } = setup();
    for (let index = 0; index < 12; index += 1) finalize(`s${index}`, [`src/field/${index}.ts`]);
    const narrow = record("narrow", ["docs/readme.md"]);
    expect(narrow.appliesToBreadth).toEqual({ share: 0, sessions: 12, windowLimit: BREADTH_SCAN_LIMIT, broad: false });
    expect(narrow.warnings).toBeUndefined();

    const fresh = setup();
    for (let index = 0; index < MIN_BREADTH_SESSIONS - 1; index += 1) fresh.finalize(`s${index}`, ["src/a.ts"]);
    const small = fresh.record("small", ["src/**"]);
    expect(small.appliesToBreadth).toEqual({
      share: 1,
      sessions: MIN_BREADTH_SESSIONS - 1,
      windowLimit: BREADTH_SCAN_LIMIT,
      broad: false,
    });
    expect(small.warnings).toBeUndefined();
  });

  it("says nothing without appliesTo, without comparable Sessions, or for a duplicate retry", () => {
    const { store, root, finalize, wide, record } = setup();
    expect(record("none", []).appliesToBreadth).toBeUndefined();
    finalize("bulk", wide("bulk", "src/a.ts"));
    finalize("empty", []);
    expect(record("no-sample", ["src/**"]).appliesToBreadth).toBeUndefined();
    for (let index = 0; index < 12; index += 1) finalize(`s${index}`, [`src/${index}.ts`]);
    const first = record("retry", ["src/**"]);
    expect(first.warnings).toBeDefined();
    const duplicate = store.recordKnowledge(
      {
        projectRoot: root,
        idempotencyKey: "retry",
        kind: "gotcha",
        title: "Clover retry",
        body: "Mow before the seed heads open.",
        appliesTo: ["src/**"],
      },
      "agent",
    );
    expect(duplicate).toMatchObject({ outcome: "knowledge_recorded", duplicate: true });
    expect(duplicate).not.toHaveProperty("appliesToBreadth");
  });

  it("takes the share over the newest Sessions only, and says over how many", () => {
    const { insertRaw, record } = setup();
    const total = BREADTH_SCAN_LIMIT + 5;
    insertRaw(
      Array.from({ length: total }, (_, index) => ({
        id: `bulk-${index}`,
        changedFilesJson: JSON.stringify([index < 5 ? "src/field/old.ts" : `docs/${index}.md`]),
        completedAt: new Date(Date.UTC(2029, 5, 1) + index * 1000).toISOString(),
      })),
    );
    const result = record("over-the-window", ["src/field/**"]);
    expect(result.appliesToBreadth).toEqual({
      share: 0,
      sessions: BREADTH_SCAN_LIMIT,
      windowLimit: BREADTH_SCAN_LIMIT,
      broad: false,
    });

    // The copied template Session makes one more, so this project has exactly BREADTH_SCAN_LIMIT.
    const exact = setup();
    exact.insertRaw(
      Array.from({ length: BREADTH_SCAN_LIMIT - 1 }, (_, index) => ({
        id: `exact-${index}`,
        changedFilesJson: JSON.stringify([`docs/${index}.md`]),
        completedAt: new Date(Date.UTC(2029, 5, 1) + index * 1000).toISOString(),
      })),
    );
    expect(exact.record("exactly-the-window", ["src/field/**"]).appliesToBreadth).toMatchObject({
      sessions: BREADTH_SCAN_LIMIT,
      windowLimit: BREADTH_SCAN_LIMIT,
    });
  });

  it("skips damaged and oversized changed-file lists without failing the write", () => {
    const { insertRaw, record } = setup();
    insertRaw([
      { id: "bad-text", changedFilesJson: "not json", completedAt: "2029-06-01T00:00:00.000Z" },
      { id: "null-text", changedFilesJson: "null", completedAt: "2029-06-01T00:01:00.000Z" },
      { id: "object", changedFilesJson: '{"a":1}', completedAt: "2029-06-01T00:02:00.000Z" },
      { id: "scalar", changedFilesJson: "7", completedAt: "2029-06-01T00:03:00.000Z" },
      { id: "empty", changedFilesJson: "[]", completedAt: "2029-06-01T00:04:00.000Z" },
      { id: "good", changedFilesJson: '["src/field/a.ts"]', completedAt: "2029-06-01T00:05:00.000Z" },
    ]);
    const result = record("damaged", ["src/field/**"]);
    expect(result.outcome).toBe("knowledge_recorded");
    expect(result.appliesToBreadth).toMatchObject({ share: 0.5, sessions: 2, windowLimit: BREADTH_SCAN_LIMIT });
  });

  it("is reported by an update only when appliesTo changes", () => {
    const { store, root, finalize, record, tick } = setup();
    for (let index = 0; index < 12; index += 1) finalize(`s${index}`, [`src/field/${index}.ts`]);
    const knowledge = record("update", ["docs/readme.md"]).knowledge;

    tick();
    const titled = store.updateKnowledge(
      { projectRoot: root, knowledgeId: knowledge.id, title: "Clover rule" },
      "agent",
    );
    expect(titled).toMatchObject({ outcome: "knowledge_updated" });
    expect(titled).not.toHaveProperty("appliesToBreadth");
    tick();
    const confirmed = store.updateKnowledge({ projectRoot: root, knowledgeId: knowledge.id, confirm: true }, "agent");
    expect(confirmed).not.toHaveProperty("appliesToBreadth");
    tick();
    const same = store.updateKnowledge(
      {
        projectRoot: root,
        knowledgeId: knowledge.id,
        appliesTo: ["docs/readme.md"],
      },
      "agent",
    );
    expect(same).not.toHaveProperty("appliesToBreadth");

    tick();
    const widened = store.updateKnowledge(
      { projectRoot: root, knowledgeId: knowledge.id, appliesTo: ["src/**"] },
      "agent",
    );
    if (widened.outcome !== "knowledge_updated") throw new Error("Expected an update");
    expect(widened.appliesToBreadth).toEqual({ share: 1, sessions: 12, windowLimit: BREADTH_SCAN_LIMIT, broad: true });
    expect(widened.warnings).toEqual([expect.stringContaining("touches 100% of this project's newest Sessions")]);

    tick();
    const narrowed = store.updateKnowledge(
      {
        projectRoot: root,
        knowledgeId: knowledge.id,
        appliesTo: ["src/field/3.ts"],
      },
      "agent",
    );
    if (narrowed.outcome !== "knowledge_updated") throw new Error("Expected an update");
    expect(narrowed.appliesToBreadth).toMatchObject({ sessions: 12, windowLimit: BREADTH_SCAN_LIMIT });
    expect(narrowed.warnings).toBeUndefined();
  });

  it("leaves the result without a breadth, and says so, when the comparison budget runs out", () => {
    const { finalize, record } = setup();
    for (let index = 0; index < 12; index += 1) finalize(`s${index}`, [`src/field/${index}.ts`]);
    const spent: AppliesToBudget[] = [];
    spent.push = (budget) => (budget.limit = 1);
    setAppliesToBudgetProbe(spent);
    const result = record("unchecked", ["src/**"]);
    expect(result.outcome).toBe("knowledge_recorded");
    expect(result.appliesToBreadth).toBeUndefined();
    expect(result.warnings).toEqual([expect.stringContaining("appliesTo breadth was not checked")]);
  });
});
