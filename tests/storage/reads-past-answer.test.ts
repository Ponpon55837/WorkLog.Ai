// The reads that once passed rows their answer does not hold (#659): with ten times the unrelated rows, each statement
// takes the same steps; and what they answer is what every row, filtered in JavaScript, gives.
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { vmStepsAvailable, withReadProbe } from "../../packages/storage/src/query/read-probe.js";
import { withInterleavedCommits } from "../helpers/interleaved-commits.js";
import { copyRows, fixture } from "../helpers/repro-fixture.js";

type Row = Record<string, string | number | null>;

const HOUR = 3_600_000;
const time = (day: string, hours = 0) => new Date(Date.parse(`${day}T00:00:00.000Z`) + hours * HOUR).toISOString();
const PERIOD = { start: time("2026-03-01"), end: time("2026-04-01") };
const FEW = 40;

/** Adds rows like those of a real Session: its own row, a waiting decision and a pending item, as `add` asks for them. */
function world(options: Parameters<typeof fixture>[0] = {}) {
  const f = fixture(options);
  const owner = f.project("alpha");
  const saved = f.store.finalizeSession({
    projectRoot: owner.root,
    idempotencyKey: "template",
    title: "Template",
    summary: "Template summary.",
    completedAt: time("2026-03-10"),
    workSummary: {
      outcomes: [],
      scope: [],
      decisions: [{ text: "Keep the lease table", origin: "agent_autonomous" }],
      verification: [],
      nextSteps: ["Renew the lease"],
    },
    changedFiles: [],
    verification: { status: "passed" },
  });
  if (saved.outcome !== "finalized") throw new Error("Expected a finalized Session.");
  const one = (table: string, column: string) =>
    f.db.prepare(`SELECT * FROM ${table} WHERE ${column} = ?`).get(saved.session.id) as Row;
  const session = { ...one("sessions", "id"), created_at: time("2020-01-01"), started_at: null };
  const addSession = copyRows(f.db, "sessions", session);
  const addDecision = copyRows(f.db, "session_decisions", one("session_decisions", "session_id"));
  const addItem = copyRows(f.db, "outstanding_items", one("outstanding_items", "source_session_id"));
  let count = 0;
  const add = (change: Row, { decision = false, item = false } = {}) => {
    count += 1;
    const id = `s-${String(count).padStart(6, "0")}`;
    const completed = String(change.completed_at);
    // Voided last, as a person voids it: the triggers then see the Session's records.
    const { voided_at: voidedAt = null, ...columns } = change;
    addSession({ id, idempotency_key: id, updated_at: completed, voided_at: null, ...columns });
    if (decision) addDecision({ id: `d-${id}`, session_id: id });
    if (item) addItem({ id: `i-${id}`, source_session_id: id });
    if (voidedAt !== null) f.db.prepare("UPDATE sessions SET voided_at = ? WHERE id = ?").run(voidedAt, id);
    return id;
  };
  const addMany = (total: number, each: (index: number) => void) => {
    f.db.exec("BEGIN");
    for (let index = 0; index < total; index += 1) each(index);
    f.db.exec("COMMIT");
  };
  return { f, owner, template: saved.session.id, add, addMany };
}

type World = ReturnType<typeof world>;

/** The steps of the statements of `read` that hold `fragment`; a read that ran none measured nothing. */
function stepsOf(w: World, read: () => unknown, fragment: RegExp): number {
  read();
  const { totals } = withReadProbe(w.f.db, read);
  const found = [...totals.bySql].filter(([sql]) => fragment.test(sql.replace(/\s+/g, " ")));
  expect(found.length, `statements like ${fragment}`).toBeGreaterThan(0);
  return found.reduce((sum, [, work]) => sum + work.vmSteps!, 0);
}

const report = (w: World) => {
  const value = w.f.store.getReport({ language: "zh-TW", period: "month", date: "2026-03-11" });
  if (value.outcome !== "report") throw new Error(`Expected a report (${value.outcome}).`);
  return value;
};
const context = (w: World, task?: string) => {
  const value = w.f.store.getContext(w.owner.root, task === undefined ? {} : { task });
  if (value.outcome !== "context") throw new Error(`Expected a context (${value.outcome}).`);
  return value;
};

/** A saved page that cites the template Session, which was voided and restored. */
function citingPage(w: World) {
  const { store } = w.f;
  store.requestKnowledgePageUpdate({ projectRoot: w.owner.root, slug: "architecture" });
  const saved = store.saveKnowledgePage({
    projectRoot: w.owner.root,
    slug: "architecture",
    idempotencyKey: "page",
    sections: [{ heading: "Layout", content: "The lease table.", sourceSessionIds: [w.template] }],
  });
  if (!("page" in saved)) throw new Error(`Expected a saved page (${JSON.stringify(saved)}).`);
  store.setSessionVoid({ sessionId: w.template, voided: true, reason: "A wrong record." });
  store.setSessionVoid({ sessionId: w.template, voided: false });
}

function voidRows(w: World, total: number, from: number) {
  const add = copyRows(
    w.f.db,
    "void_audit",
    w.f.db.prepare("SELECT * FROM void_audit WHERE target_type = 'session' LIMIT 1").get() as Row,
  );
  w.addMany(total, (index) => {
    const id = `v-${from + index}`;
    add({ id, target_id: id, session_id: id });
  });
}

const CASES: Array<{
  name: string;
  statement: RegExp;
  read: (w: World) => unknown;
  prepare?: (w: World) => void;
  /** Adds one row the answer does not hold. */
  unrelated: (w: World, index: number) => void;
}> = [
  {
    name: "a report's Sessions updated in the period, behind Sessions finished before it",
    statement: /s\.updated_at < \? .*LIMIT \?/,
    read: report,
    unrelated: (w, index) => w.add({ completed_at: time("2025-01-01", index) }),
  },
  {
    name: "a report's Sessions continued after the period, behind Sessions finished later",
    statement: /s\.started_at < \? .*LIMIT \?/,
    read: report,
    unrelated: (w, index) => w.add({ completed_at: time("2026-05-01", index) }),
  },
  {
    name: "a report's waiting decisions, behind those of other periods",
    statement: /COUNT\(\*\) OVER \(\) AS pending/,
    read: report,
    unrelated: (w, index) =>
      w.add({ completed_at: time(index % 2 === 0 ? "2025-01-01" : "2026-05-01", index) }, { decision: true }),
  },
  {
    name: "a context's conventions, behind Knowledge that is none",
    statement: /SELECT k\.id, k\.title FROM knowledge k .*convention_confirmed_at/,
    read: (w) => context(w),
    prepare: (w) => {
      const { outcome } = w.f.store.recordKnowledge(
        {
          projectRoot: w.owner.root,
          idempotencyKey: "rule",
          kind: "gotcha",
          title: "Rule",
          body: "Rule body.",
        },
        "agent",
      );
      expect(outcome).toBe("knowledge_recorded");
    },
    unrelated: (w, index) => {
      const template = w.f.db.prepare("SELECT * FROM knowledge WHERE title = 'Rule'").get() as Row;
      const id = `k-${index}`;
      copyRows(w.f.db, "knowledge", template)({ id, idempotency_key: id, title: id });
    },
  },
  {
    name: "the items related to a task, behind those of voided Sessions",
    statement: /SELECT i\.id, i\.source_session_id, i\.position, i\.text/,
    read: (w) => context(w, "lease"),
    unrelated: (w, index) =>
      w.add({ completed_at: time("2025-01-01", index), voided_at: time("2026-06-01") }, { item: true }),
  },
  {
    name: "the source Sessions of those items, behind voided ones",
    statement: /substr\(s\.summary, 1, 2000\) AS summary/,
    read: (w) => context(w, "lease"),
    unrelated: (w, index) =>
      w.add({ completed_at: time("2025-01-01", index), voided_at: time("2026-06-01") }, { item: true }),
  },
];

describe("a read's unrelated rows", () => {
  it.runIf(vmStepsAvailable()).each(CASES)("cost no step: $name", ({ statement, read, prepare, unrelated }) => {
    const w = world();
    prepare?.(w);
    w.addMany(FEW, (index) => unrelated(w, index));
    const few = stepsOf(w, () => read(w), statement);
    w.addMany(FEW * 9, (index) => unrelated(w, FEW + index));
    expect(stepsOf(w, () => read(w), statement)).toBe(few);
  });

  it.runIf(vmStepsAvailable())("cost no step: the void history of a page's sources", { timeout: 60_000 }, () => {
    const w = world();
    citingPage(w);
    const pageContext = () => {
      const { outcome } = w.f.store.getKnowledgePageContext({ projectRoot: w.owner.root, slug: "architecture" });
      expect(outcome).toBe("knowledge_page_context");
    };
    // What a reminder of the page follows, which counts how often each source was voided and restored.
    const { id: pageId } = w.f.db.prepare("SELECT id FROM knowledge_pages").get() as { id: string };
    const reminder = () => {
      const { related } = w.f.store["knowledgePages"].remindersById().factsOf([pageId]).get(pageId)!;
      expect(related.filter((fact) => fact.startsWith("review:") && fact.endsWith(",2]"))).not.toHaveLength(0);
    };
    const statements = { events: /SELECT a\.target_id, a\.action|SELECT target_id, action/, counted: /AS voidChanges/ };
    const measure = () => [stepsOf(w, pageContext, statements.events), stepsOf(w, reminder, statements.counted)];
    voidRows(w, 1_000, 0);
    const few = measure();
    voidRows(w, 9_000, 1_000);
    expect(measure()).toEqual(few);
  });
});

/** Every Session as a report's three lists beside its period hold them, by the rules read on every row. */
function spanningTruth(w: World) {
  const rows = w.f.db.prepare("SELECT * FROM sessions").all() as Array<Record<string, string | null>>;
  const live = rows.filter((row) => row.voided_at === null && !String(row.verification_json).includes("in_progress"));
  const newest = (keep: (row: Record<string, string>) => boolean) =>
    (live as Array<Record<string, string>>)
      .filter(keep)
      .sort((a, b) => b.completed_at!.localeCompare(a.completed_at!) || Number(b.walk_seq) - Number(a.walk_seq))
      .slice(0, 20)
      .map(({ id }) => id);
  const inPeriod = (at: string | null | undefined) => Boolean(at) && at! >= PERIOD.start && at! < PERIOD.end;
  return {
    startedEarlier: newest(
      (row) => Boolean(row.started_at) && row.started_at! < PERIOD.start && inPeriod(row.completed_at),
    ),
    continuedLater: newest((row) => inPeriod(row.started_at) && row.completed_at! >= PERIOD.end),
    updatedInPeriod: newest(
      (row) =>
        inPeriod(row.updated_at) &&
        row.completed_at! < PERIOD.start &&
        Date.parse(row.updated_at!) > Date.parse(row.created_at!) + 60_000,
    ),
  };
}

const EDGES = [-1, 0, 1, 59_999, 60_000, 60_001, 24 * HOUR - 1, 24 * HOUR, 24 * HOUR + 1, 47 * HOUR, 400 * HOUR];
const near = (instant: string) => EDGES.map((ms) => new Date(Date.parse(instant) + ms).toISOString());

describe("a report's Sessions beside its period", () => {
  it("are those every row gives, at each edge of the period, a day, a minute and a length", () => {
    const w = world();
    expect(report(w).spanning).toMatchObject({ startedEarlier: [], continuedLater: [], updatedInPeriod: [] });
    // Before the period by an hour to half a year: short Sessions and long ones of several length classes.
    const before = [1, 24, 25, 48, 400, 4_000].map((hours) =>
      new Date(Date.parse(PERIOD.start) - hours * HOUR).toISOString(),
    );
    const starts = [...before, ...near(PERIOD.start), ...near(PERIOD.end), null];
    const ends = [...near(PERIOD.end), time("2026-07-01"), time("2027-01-01"), ...near(PERIOD.start)];
    const seen = { startedEarlier: 0, continuedLater: 0, updatedInPeriod: 0 };
    // Lists of 20: each part of the edges is judged on its own.
    for (const start of starts) {
      w.f.db.exec("UPDATE sessions SET voided_at = '2026-06-01T00:00:00.000Z' WHERE id LIKE 's-%'");
      w.addMany(ends.length, (index) => w.add({ completed_at: ends[index]!, started_at: start }));
      const changes = [...near(PERIOD.start), ...near(PERIOD.end)];
      const completed = start !== null && start < PERIOD.start ? start : time("2026-02-01");
      w.addMany(changes.length, (index) =>
        w.add({ completed_at: completed, created_at: start ?? completed, updated_at: changes[index]! }),
      );
      w.add({ completed_at: ends[1]!, started_at: PERIOD.start, voided_at: ends[2]! });
      w.add({ completed_at: ends[1]!, started_at: PERIOD.start, verification_json: '{"status":"in_progress"}' });
      const { startedEarlier, continuedLater, updatedInPeriod } = report(w).spanning;
      const answered = {
        startedEarlier: startedEarlier.map(({ id }) => id),
        continuedLater: continuedLater.map(({ id }) => id),
        updatedInPeriod: updatedInPeriod.map(({ id }) => id),
      };
      const expected = spanningTruth(w);
      expect(answered, String(start)).toEqual(expected);
      seen.startedEarlier += expected.startedEarlier.length;
      seen.continuedLater += expected.continuedLater.length;
      seen.updatedInPeriod += expected.updatedInPeriod.length;
    }
    expect(seen.startedEarlier).toBeGreaterThan(50);
    expect(seen.continuedLater).toBeGreaterThan(50);
    expect(seen.updatedInPeriod).toBeGreaterThan(50);
  });
});

describe("a context's pending items", () => {
  it("are counted and compared in one snapshot, whatever is committed between two statements", () => {
    const w = world({ onDisk: true });
    const other = new DatabaseSync(w.f.db.location()!);
    try {
      const item = other.prepare("SELECT * FROM outstanding_items LIMIT 1").get() as Row;
      const addItem = copyRows(other, "outstanding_items", item);
      let commits = 0;
      const { value } = withInterleavedCommits(
        w.f.db,
        () => {
          addItem({ id: `other-${commits}`, position: commits + 1 });
          commits += 1;
        },
        { catchUp: () => undefined },
        () => context(w, "lease"),
      );
      expect(commits).toBeGreaterThan(10);
      expect(value.pendingOutstandingItemsTotal).toBeGreaterThan(1);
      // Every item names the lease, so what the task was compared with is all there is.
      expect(value.relevant!.outstandingItems!.total).toBe(value.pendingOutstandingItemsTotal);
    } finally {
      other.close();
    }
  });
});
