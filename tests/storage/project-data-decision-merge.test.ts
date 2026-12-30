import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProjectDataImportInput } from "../../packages/core/src/index.js";
import { canonicalizeProjectRoot } from "../../packages/project-policy/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { importChoosing } from "../helpers/import-choices.js";
import { countTablesByTime } from "../helpers/row-versions.js";
import { asRead } from "../helpers/submit-as-read.js";

// Two machines, each write a real one. Fictional data only.
interface Machine {
  store: WorkIntelligenceStore;
  root: string;
}

interface World {
  a: Machine;
  b: Machine;
  projectId: string;
  sessionId: string;
}

interface Row {
  id: string;
  text: string;
  position: number;
  retired_at: string | null;
  review_status: string;
}

const stores: WorkIntelligenceStore[] = [];
const tempDirs: string[] = [];

afterEach(() => {
  vi.useRealTimers();
  for (const store of stores.splice(0)) store.close();
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true });
});

/** Each write happens a minute after the last, so which one is newer never depends on how fast the test ran. */
let minutes = 0;
function later(): void {
  minutes += 1;
  vi.setSystemTime(new Date(Date.UTC(2026, 9, 1, 0, minutes)));
}

const summary = (decisions: string[]) => ({
  outcomes: ["o"],
  scope: ["s"],
  decisions: decisions.map((text) => ({ text, origin: "agent_autonomous" as const })),
  verification: ["v"],
  nextSteps: [] as string[],
});

function world(decisions: string[]): World {
  vi.useFakeTimers({ toFake: ["Date"] });
  minutes = 0;
  later();
  const parent = realpathSync.native(mkdtempSync(join(tmpdir(), "wi-decision-merge-")));
  tempDirs.push(parent);
  const machine = (name: string): Machine => {
    const root = join(parent, name);
    mkdirSync(root);
    const store = new WorkIntelligenceStore(join(parent, `${name}.sqlite`));
    stores.push(store);
    return { store, root };
  };
  const a = machine("a");
  const b = machine("b");
  const project = a.store.addProject("Decision merge", a.root);
  a.store.updateProject(project.id, { status: "tracked" });
  const finalized = a.store.finalizeSession({
    projectRoot: a.root,
    idempotencyKey: "decision-merge",
    title: "Decision merge",
    summary: "Synthetic.",
    completedAt: "2026-10-01T00:00:00.000Z",
    workSummary: summary(decisions),
  });
  if (finalized.outcome !== "finalized") throw new Error("The Session must be accepted.");
  const made = { a, b, projectId: project.id, sessionId: finalized.session.id };
  sync(made, "a", "b");
  b.store.updateProject(project.id, { status: "tracked" });
  return made;
}

function fileOf(w: World, from: "a" | "b", to: "a" | "b"): ProjectDataImportInput {
  return {
    bundle: w[from].store.exportProjectData({ projectIds: [w.projectId] }),
    strategy: "newer-wins",
    ...(from === to
      ? {}
      : { remap: [{ from: canonicalizeProjectRoot(w[from].root), to: canonicalizeProjectRoot(w[to].root) }] }),
  };
}

/**
 * Imports, holding the preview to the result, and fails on any conflict. The later Session was made knowing the earlier:
 * these tests are of the lists that follow from the one an import takes.
 */
function sync(w: World, from: "a" | "b", to: "a" | "b"): boolean {
  later();
  countTablesByTime(["sessions"], [w.a.store, w.b.store]);
  const input = fileOf(w, from, to);
  const preview = w[to].store.previewProjectDataImport(input);
  const result = w[to].store.importProjectData(input);
  expect(Object.values(result.conflicts).filter(Boolean)).toEqual([]);
  expect(result.changed).toBe(preview.writesData);
  return result.changed;
}

/** The two list the same words as rows of their own that say another state: the Session is asked about, and taken. */
function syncAsked(w: World, from: "a" | "b", to: "a" | "b"): void {
  later();
  countTablesByTime(["sessions"], [w.a.store, w.b.store]);
  const { asked } = importChoosing(w[to].store, fileOf(w, from, to), "file");
  expect(asked.map(({ table, id }) => [table, id])).toEqual([["sessions", w.sessionId]]);
}

function query<T>(w: World, on: "a" | "b", sql: string): T[] {
  const db = new DatabaseSync(w[on].store.databasePath, { readOnly: true });
  try {
    return db.prepare(sql).all() as T[];
  } finally {
    db.close();
  }
}

const rows = (w: World, on: "a" | "b"): Row[] =>
  query(w, on, "SELECT id, text, position, retired_at, review_status FROM session_decisions ORDER BY position, id");
const listed = (w: World, on: "a" | "b") =>
  rows(w, on)
    .filter((row) => row.retired_at === null)
    .map((row) => [row.text, row.position, row.review_status]);

function review(w: World, on: "a" | "b", text: string): void {
  later();
  const id = rows(w, on).find((row) => row.text === text)!.id;
  const result = w[on].store.reviewSessionDecision({
    projectRoot: w[on].root,
    decisionId: id,
    reviewStatus: "confirmed",
  });
  expect(result.outcome).toBe("session_decision_reviewed");
}

function rewrite(w: World, on: "a" | "b", decisions: string[]): void {
  later();
  const result = w[on].store.updateSessionWorkSummary(
    {
      sessionId: w.sessionId,
      idempotencyKey: `rewrite-${minutes}`,
      workSummary: summary(decisions),
    },
    "web",
  );
  expect(result.outcome).toBe("work_summary_updated");
}

/** Gives a row a chosen ID. Only for a row nothing else points at yet. */
function identify(w: World, on: "a" | "b", text: string, id: string): void {
  const db = new DatabaseSync(w[on].store.databasePath);
  db.prepare("UPDATE session_decisions SET id = ? WHERE text = ?").run(id, text);
  db.close();
}

function retitle(w: World, on: "a" | "b"): void {
  later();
  expect(w[on].store.updateSessionTitle({ sessionId: w.sessionId, title: `Retitled ${minutes}` }).outcome).toBe(
    "title_updated",
  );
}

describe("decisions after imports between two machines", () => {
  it("takes a rewrite that dropped a decision the other machine reviewed, without failing the import", () => {
    const w = world(["D1", "D2"]);
    review(w, "a", "D1");
    rewrite(w, "a", ["D2"]);
    sync(w, "a", "b");
    expect(rows(w, "b")).toEqual(rows(w, "a"));
    expect(sync(w, "a", "b")).toBe(false);
  });

  it("settles on the same rows when the machine that rewrote the list lost the Session", () => {
    const w = world(["D1", "D2"]);
    review(w, "b", "D1");
    rewrite(w, "b", ["D2"]);
    retitle(w, "a");
    for (let round = 0; round < 2; round += 1) {
      sync(w, "b", "a");
      sync(w, "a", "b");
    }
    expect(rows(w, "a")).toEqual(rows(w, "b"));
    expect(listed(w, "a")).toEqual([
      ["D1", 0, "confirmed"],
      ["D2", 1, "pending"],
    ]);
  });

  it("carries a review to the machine whose newer Session still lists the decision", () => {
    const w = world(["D1", "D2"]);
    review(w, "b", "D1");
    rewrite(w, "b", ["D3"]);
    retitle(w, "a");
    sync(w, "b", "a");
    expect(listed(w, "a")).toEqual([
      ["D1", 0, "confirmed"],
      ["D2", 1, "pending"],
    ]);
  });

  it("writes nothing for its own file or for the same file again, after rows moved", () => {
    const w = world(["X", "Y"]);
    expect(sync(w, "a", "a")).toBe(false);
    rewrite(w, "a", ["Y", "X"]);
    expect(sync(w, "a", "b")).toBe(true);
    expect(sync(w, "a", "b")).toBe(false);
    expect(sync(w, "b", "b")).toBe(false);
  });

  it("retires, not deletes, a row in an open review request that finds no place", () => {
    const w = world(["Q"]);
    later();
    expect(w.a.store.requestAgentReview({ projectRoot: w.a.root, idempotencyKey: "open-review" }).outcome).toBe(
      "agent_review_request",
    );
    // The other machine holds the same words under a later ID, reviewed, and that copy is chosen.
    const theirs = "ffffffff-ffff-4fff-bfff-ffffffffffff";
    const db = new DatabaseSync(w.b.store.databasePath);
    db.prepare(
      "UPDATE session_decisions SET id = ?, review_status = 'confirmed', reviewed_at = ?, reviewed_by = 'user'",
    ).run(theirs, "2026-10-02T00:00:00.000Z");
    db.close();
    const held = rows(w, "a")[0]!.id;
    syncAsked(w, "b", "a");
    expect(rows(w, "a").map((row) => [row.id, row.retired_at !== null])).toEqual([
      [theirs, false],
      [held, true],
    ]);
  });

  it.each(["an import", "a rewrite"])("lets the review of a row that %s took off the list be finished", (how) => {
    const w = world(["Q"]);
    later();
    const asked = w.a.store.requestAgentReview({ projectRoot: w.a.root, idempotencyKey: "open-review" });
    if (asked.outcome !== "agent_review_request") throw new Error(asked.outcome);
    const held = rows(w, "a")[0]!.id;
    if (how === "a rewrite") rewrite(w, "a", ["Other"]);
    else {
      identify(w, "b", "Q", "ffffffff-ffff-4fff-bfff-ffffffffffff");
      review(w, "b", "Q");
      syncAsked(w, "b", "a");
    }
    expect(rows(w, "a").find(({ id }) => id === held)!.retired_at).not.toBeNull();
    later();
    const done = w.a.store.submitAgentReviewVerdicts(
      asRead(w.a.store, {
        requestId: asked.request.id,
        idempotencyKey: "submit",
        complete: true,
        verdicts: [{ itemKind: "decision", itemId: held, verdict: "confirm", reason: "Fictional reason." }],
      }),
    );
    expect(done).toMatchObject({ outcome: "agent_review_verdicts_submitted", request: { status: "completed" } });
    expect(query(w, "a", "SELECT id FROM agent_review_requests WHERE status <> 'completed'")).toEqual([]);
  });

  // Rows are planned in ID order, so each case runs with the two IDs both ways round.
  const LOW = "00000000-0000-4000-8000-000000000001";
  const HIGH = "ffffffff-ffff-4fff-bfff-ffffffffffff";
  const orders = [
    ["lower", LOW, HIGH],
    ["higher", HIGH, LOW],
  ] as const;

  it.each(orders)("gives a place to a row behind one that stays unwritten: the %s ID first", (_name, one, two) => {
    const w = world(["D1", "D2"]);
    for (const on of ["a", "b"] as const) {
      identify(w, on, "D1", one);
      identify(w, on, "D2", two);
    }
    review(w, "a", "D1");
    rewrite(w, "b", ["N"]);
    sync(w, "a", "b");
    expect(listed(w, "b")).toEqual([["N", 0, "pending"]]);
    expect(rows(w, "b").find((row) => row.text === "D1")).toMatchObject({ id: one, review_status: "confirmed" });
    expect(sync(w, "a", "b")).toBe(false);
  });

  it.each(orders)(
    "lists the reviewed copy both machines wrote once it is chosen: the %s ID first",
    (_name, one, two) => {
      const w = world(["O"]);
      rewrite(w, "a", ["X", "D"]);
      identify(w, "a", "D", one);
      review(w, "a", "D");
      rewrite(w, "b", ["D"]);
      identify(w, "b", "D", two);
      syncAsked(w, "a", "b");
      expect(listed(w, "b")).toContainEqual(["D", 1, "confirmed"]);
      expect(sync(w, "a", "b")).toBe(false);
    },
  );

  it("records the same time on both machines when each takes a row off its list itself", () => {
    const w = world(["D1", "D2"]);
    review(w, "a", "D1");
    rewrite(w, "b", ["D2"]);
    later();
    const files = [fileOf(w, "b", "a"), fileOf(w, "a", "b")] as const;
    later();
    w.a.store.importProjectData(files[0]);
    later();
    w.b.store.importProjectData(files[1]);
    expect(rows(w, "a")).toEqual(rows(w, "b"));
    expect(rows(w, "a").filter((row) => row.retired_at !== null)).toHaveLength(1);
  });
});

// Fake values: lines the import rewrites.
const BODY = "QUJD".repeat(16);
const IMPORTED_LINES = ["-----BEGIN " + "PRIVATE KEY-----", BODY, "-----END " + "PRIVATE KEY-----"];

describe("decisions of a file whose summary the import rewrites", () => {
  it("take the summary's words", () => {
    const w = world(["one", "two", "three"]);
    later();
    const db = new DatabaseSync(w.a.store.databasePath);
    db.prepare(
      "UPDATE sessions SET work_summary_json = json_set(work_summary_json, '$.decisions', json(?)), updated_at = ?",
    ).run(JSON.stringify(IMPORTED_LINES), new Date().toISOString());
    IMPORTED_LINES.forEach((line, position) =>
      db.prepare("UPDATE session_decisions SET text = ? WHERE position = ?").run(line, position),
    );
    db.close();
    const input = fileOf(w, "a", "b");
    // The file as an earlier version wrote it.
    const raw: ProjectDataImportInput = {
      ...input,
      bundle: {
        ...input.bundle,
        tables: {
          ...input.bundle.tables,
          sessions: input.bundle.tables.sessions.map((session) => ({
            ...session,
            work_summary_json: JSON.stringify({
              ...(JSON.parse(String(session.work_summary_json)) as object),
              decisions: IMPORTED_LINES,
            }),
          })),
          session_decisions: input.bundle.tables.session_decisions.map((row) => ({
            ...row,
            text: IMPORTED_LINES[Number(row.position)]!,
          })),
        },
      },
    };
    later();
    w.b.store.importProjectData(raw);

    const stored = query<{ work_summary_json: string }>(w, "b", "SELECT work_summary_json FROM sessions")[0]!;
    const decisions = (JSON.parse(stored.work_summary_json) as { decisions: string[] }).decisions;
    expect(JSON.stringify(decisions)).not.toContain(BODY);
    expect(listed(w, "b").map(([text]) => text)).toEqual(decisions);
  });
});
