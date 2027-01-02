// The total beside the first page of an Agent's list (#659): it is the number of items a walk to the end lists, and the
// number the database holds, whatever the page's size, the rows' times and the state of the search index.
import type { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { AGENT_ANSWER_CHARACTERS, type Completeness } from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { resetProjection } from "../../packages/storage/src/projector/projector.js";
import { SESSION_TEXT } from "../../packages/storage/src/projector/session-text.js";
import { withReadProbe } from "../../packages/storage/src/query/read-probe.js";
import { runImmediateTransaction } from "../../packages/storage/src/sqlite-transaction.js";
import { buildProjections } from "../helpers/build-projections.js";
import { at, copyRows, fixture, type Fixture } from "../helpers/repro-fixture.js";

type Row = Record<string, unknown>;
interface Page {
  outcome: string;
  items: Array<{ id: string } | { sessionId: string }>;
  completeness: Completeness;
  total?: number;
}

type Owner = ReturnType<Fixture["project"]>;
/** Adds a row to a project's list: one that the list's filter holds, or not. */
type Add = (owner: Owner, id: string, time: string, listed: boolean) => void;

interface List {
  /** The rows others are copied from are of a project of their own, so a project starts with none. */
  seed: (f: Fixture) => Add;
  /** Filters under which exactly the rows added as listed are listed. */
  filter: Record<string, unknown>;
  read: (store: WorkIntelligenceStore, input: never) => unknown;
  /** The rows of the filter, asked of the tables alone. */
  countSql: string;
}

/** Copies of one finalized Session. */
function sessionCopies(f: Fixture) {
  const id = f.finalize(f.project("template"), "template", { completedAt: at(1), files: ["src/a.ts"] });
  return copyRows(f.db, "sessions", f.db.prepare("SELECT * FROM sessions WHERE id = ?").get(id) as Row);
}

function requestList(
  table: "report_synthesis_requests" | "metadata_backfill_requests" | "outstanding_cleanup_requests",
) {
  const extra = {
    report_synthesis_requests: {
      scope_type: "project",
      source_session_ids_json: '["s-1"]',
      period: "day",
      range_from: "2026-01-01",
      range_to: "2026-01-01",
    },
    metadata_backfill_requests: { scope_type: "project", source_session_ids_json: '["s-1"]' },
    outstanding_cleanup_requests: { item_count: 1 },
  }[table];
  return {
    seed: (f: Fixture): Add => {
      const add = copyRows(f.db, table, {
        id: "",
        project_id: "",
        idempotency_key: "",
        status: "",
        requested_at: "",
        ...extra,
      });
      return (owner, id, time, listed) =>
        add({
          id,
          project_id: owner.id,
          idempotency_key: id,
          requested_at: time,
          status: listed ? "completed" : "cancelled",
        });
    },
    filter: { status: "completed" },
    countSql: `SELECT COUNT(*) AS n FROM ${table} WHERE project_id = ? AND status = 'completed'`,
  };
}

const seedSessions: List["seed"] = (f) => {
  const add = sessionCopies(f);
  const withVoid = new Set<string>();
  return ({ id: projectId }, id, time, listed) => {
    const title = listed ? "Orchard needle" : "Orchard";
    const row = { id, project_id: projectId, idempotency_key: id, completed_at: time, title };
    add(row);
    // One Session in the list's words that is void: no list and no total holds it.
    if (!withVoid.has(projectId)) add({ ...row, id: `${id}-void`, idempotency_key: `${id}-void`, voided_at: at(9) });
    withVoid.add(projectId);
  };
};

const LISTS: Record<string, List> = {
  "work_list_sessions, its words": {
    seed: seedSessions,
    filter: { q: "needle" },
    read: (store, input) => store.listSessionsForAgent(input),
    countSql:
      "SELECT COUNT(*) AS n FROM sessions WHERE project_id = ? AND voided_at IS NULL AND instr(title, 'needle') > 0",
  },
  "work_list_sessions, no words": {
    seed: (f) => {
      const add = seedSessions(f);
      return (owner, id, time, listed) => add(owner, id, listed ? time : at(-40), listed);
    },
    filter: { from: "2025-12-25" },
    read: (store, input) => store.listSessionsForAgent(input),
    countSql:
      "SELECT COUNT(*) AS n FROM sessions WHERE project_id = ? AND voided_at IS NULL AND completed_at > '2025-12-25'",
  },
  work_search_knowledge: {
    seed: (f) => {
      const recorded = f.store.recordKnowledge(
        {
          projectRoot: f.project("template").root,
          idempotencyKey: "template",
          kind: "gotcha",
          title: "Orchard rule",
          body: "Orchard rule body.",
          appliesTo: [],
        },
        "agent",
      );
      if (recorded.outcome !== "knowledge_recorded") throw new Error(recorded.outcome);
      const { id } = recorded.knowledge;
      const add = copyRows(f.db, "knowledge", f.db.prepare("SELECT * FROM knowledge WHERE id = ?").get(id) as Row);
      return (owner, id, time, listed) =>
        add({
          id,
          project_id: owner.id,
          idempotency_key: id,
          title: listed ? "Orchard needle rule" : "Orchard rule",
          created_at: time,
          updated_at: time,
        });
    },
    filter: { q: "orchard needle" },
    read: (store, input) => store.searchKnowledgeCompactForAgent(input),
    countSql: `SELECT COUNT(*) AS n FROM knowledge
               WHERE project_id = ? AND status = 'active' AND instr(title, 'needle') > 0`,
  },
  work_list_outstanding_cleanup_requests: {
    ...requestList("outstanding_cleanup_requests"),
    read: (store, input) => store.listOutstandingCleanupRequestsForAgent(input),
  },
  work_list_report_synthesis_requests: {
    ...requestList("report_synthesis_requests"),
    read: (store, input) => store.listReportSynthesisRequestsByCursor(input),
  },
  work_list_metadata_backfill_requests: {
    ...requestList("metadata_backfill_requests"),
    read: (store, input) => store.listMetadataBackfillRequestsByCursor(input),
  },
  work_preview_metadata_backfill: {
    seed: (f) => {
      const add = sessionCopies(f);
      return (owner, id, time, listed) =>
        add({
          id,
          project_id: owner.id,
          idempotency_key: id,
          completed_at: time,
          ...(listed ? { verification_json: null } : {}),
        });
    },
    filter: {},
    read: (store, input) => store.previewMetadataBackfillByCursor(input),
    countSql: `SELECT COUNT(*) AS n FROM sessions
               WHERE project_id = ? AND voided_at IS NULL AND verification_json IS NULL`,
  },
};

const TIMES: Record<string, (index: number) => string> = {
  "one instant": () => at(3),
  "spread times": (index) => new Date(Date.parse(at(3)) + index * 60_000).toISOString(),
};

const LIMIT = 5;

function pageOf(list: List, store: WorkIntelligenceStore, input: Row): Page {
  const page = list.read(store, input as never) as Page;
  if (!Array.isArray(page.items)) throw new Error(`Unexpected outcome ${page.outcome}.`);
  return page;
}

const nextCursor = ({ completeness }: Page) => ("nextCursor" in completeness ? completeness.nextCursor : undefined);

/** Every page to the end; `between` runs after each. */
function walk(list: List, store: WorkIntelligenceStore, input: Row, between?: (page: number) => void): Page[] {
  const pages: Page[] = [];
  let cursor: string | undefined;
  do {
    const page = pageOf(list, store, { limit: LIMIT, ...input, ...(cursor ? { cursor } : {}) });
    pages.push(page);
    between?.(pages.length);
    cursor = nextCursor(page);
  } while (cursor);
  return pages;
}

const lengthOf = (pages: readonly Page[]) => pages.reduce((sum, page) => sum + page.items.length, 0);

/** A store of one kind of list, in which each `project` is seeded and read on its own. */
function world(list: List, options: { onDisk?: boolean } = {}) {
  const f = fixture(options);
  const add = list.seed(f);
  let projects = 0;
  /** `listed` rows of the list, then `others` that its filter leaves out: the listed ones are read last. */
  const project = ({ listed, others = 0, time = TIMES["spread times"]! }: SeedOptions) => {
    const name = `p${(projects += 1)}`;
    const owner = f.project(name);
    f.db.exec("BEGIN");
    for (let index = 0; index < listed; index += 1) add(owner, `${name}-listed-${index}`, time(index), true);
    for (let index = 0; index < others; index += 1) add(owner, `${name}-other-${index}`, time(listed + index), false);
    f.db.exec("COMMIT");
    const stored = () => (f.db.prepare(list.countSql).get(owner.id) as { n: number }).n;
    const scope = list === LISTS.work_preview_metadata_backfill ? { projectRoot: owner.root } : { projectId: owner.id };
    return { owner, stored, input: { ...scope, ...list.filter } as Row };
  };
  return { ...f, add, seeded: project };
}
interface SeedOptions {
  listed: number;
  others?: number;
  time?: (index: number) => string;
}

const SIZES: Array<Omit<SeedOptions, "time">> = [
  { listed: 0, others: 3 },
  { listed: 1, others: 3 },
  { listed: LIMIT, others: 3 },
  { listed: LIMIT + 1, others: 3 },
  { listed: 3 * LIMIT + 2, others: 3 },
  // Only the last of 2,001 is listed.
  { listed: 1, others: 2_000 },
];

describe.each(Object.entries(LISTS))("the total of %s", (_name, list) => {
  it("is what the walk lists and the database holds, for lists of every size and rows of one time or many", () => {
    const { store, seeded } = world(list);
    for (const [times, time] of Object.entries(TIMES)) {
      for (const size of SIZES) {
        const label = `${size.listed} listed, ${size.others} not, ${times}`;
        const { input, stored } = seeded({ ...size, time });
        const [first, ...rest] = walk(list, store, input);
        expect([first!.total, lengthOf([first!, ...rest]), stored()], label).toEqual(Array(3).fill(size.listed));
        for (const page of rest) expect(page, label).not.toHaveProperty("total");
      }
    }
  });

  it("is of the page's snapshot, whatever is committed while the page is read", () => {
    const { store, seeded } = world(list, { onDisk: true });
    const { input } = seeded({ listed: LIMIT + 2 });
    const writer = new WorkIntelligenceStore(store.databasePath);
    try {
      let written = false;
      const page = pageOf(list, store, {
        ...input,
        limit: LIMIT,
        budget: {
          capacity: AGENT_ANSWER_CHARACTERS,
          frame: () => 100,
          weigh: () => {
            if (!written) removeOne(writer.databaseHandle);
            written = true;
            return 10;
          },
        },
      });
      expect(written).toBe(true);
      expect(page.items).toHaveLength(LIMIT);
      expect(page.total).toBe(LIMIT + 2);
      expect(pageOf(list, store, { ...input, limit: LIMIT }).total).toBe(LIMIT + 1);
    } finally {
      writer.close();
    }
  });

  it("follows a row that leaves the list during a walk when the first page is read again", () => {
    const { store, db, seeded } = world(list);
    const { input } = seeded({ listed: 3 * LIMIT });
    const pages = walk(list, store, input, (page) => {
      if (page === 1) removeOne(db);
    });
    expect(pages[0]!.total).toBe(3 * LIMIT);
    for (const page of pages.slice(1)) expect(page).not.toHaveProperty("total");
    expect(lengthOf(pages)).toBe(3 * LIMIT - 1);
    expect(pageOf(list, store, { ...input, limit: LIMIT }).total).toBe(3 * LIMIT - 1);
  });
});

/** The oldest listed row leaves its list: a Session is voided, Knowledge archived, a request cancelled. */
function removeOne(db: DatabaseSync): void {
  const id = "p1-listed-0";
  db.prepare("UPDATE sessions SET voided_at = ? WHERE id = ?").run(at(9), id);
  db.prepare("UPDATE knowledge SET status = 'archived' WHERE id = ?").run(id);
  for (const table of ["outstanding_cleanup_requests", "report_synthesis_requests", "metadata_backfill_requests"]) {
    db.prepare(`UPDATE ${table} SET status = 'cancelled' WHERE id = ?`).run(id);
  }
}

describe("the total of a Session search", () => {
  const list = LISTS["work_list_sessions, its words"]!;

  it("is the page-number list's, before, while and after the index is built, for words of any length", () => {
    const { store, db, add, seeded } = world(list);
    const { owner, input } = seeded({ listed: 2 * LIMIT + 3, others: 20 });
    const compare = () => {
      for (const q of ["needle", "orchard", "ne", "e", "orchard needle", "nowhere"]) {
        for (const voided of ["exclude", "include", "only"] as const) {
          const web = store.listSessionsPage({ projectId: owner.id, query: q, voided, trackedOnly: true });
          const agent = walk(list, store, { ...input, q, voided });
          expect([agent[0]!.total, lengthOf(agent)], `${q} ${voided}`).toEqual([
            web.pageInfo.total,
            web.pageInfo.total,
          ]);
        }
      }
    };
    runImmediateTransaction(db, () => resetProjection(db, SESSION_TEXT));
    compare();
    buildProjections(store);
    compare();
    add(owner, "late", at(5), true);
    compare();
  });

  it("is the page-number list's for every filter without words", () => {
    const { store, seeded } = world(list);
    const { owner } = seeded({ listed: 2 * LIMIT + 3, others: 20 });
    for (const filter of [
      {},
      { voided: "include" as const },
      { voided: "only" as const },
      { from: "2026-01-04", to: "2026-01-04" },
    ]) {
      for (const scope of [{ projectId: owner.id }, {}]) {
        const web = store.listSessionsPage({ ...scope, ...filter, trackedOnly: true });
        if (!("pageInfo" in web)) throw new Error(web.outcome);
        expect(pageOf(list, store, { ...scope, ...filter, limit: LIMIT }).total).toBe(web.pageInfo.total);
      }
    }
  });

  it("says one match is there though the first page, 2,000 Sessions examined, holds none and continues", () => {
    const { store, seeded } = world(list);
    const { input } = seeded({ listed: 1, others: 2_000 });
    const [first, second] = walk(list, store, input);
    expect(first).toMatchObject({ items: [], total: 1, completeness: { state: "partial" } });
    expect(second!.items).toHaveLength(1);
  });
});

describe("the total of a Knowledge search", () => {
  const list = LISTS.work_search_knowledge!;

  it("counts no relaxed match", () => {
    const { store, seeded } = world(list);
    const { input } = seeded({ listed: 0, others: 4 });
    buildProjections(store);
    const page = pageOf(list, store, { ...input, q: "orchard rule body needle" }) as Page & {
      match?: string;
      relaxedMatches?: unknown[];
    };
    expect(page.match).toBe("relaxed");
    expect(page.relaxedMatches!.length).toBeGreaterThan(0);
    expect(page.total).toBe(0);
  });
});

describe("the work of a total", () => {
  it.each(Object.entries(LISTS))("%s: a list that ends on its first page is not counted", (_name, list) => {
    const { store, db, seeded } = world(list);
    const { input } = seeded({ listed: LIMIT - 1 });
    // Until its index is built, a search also counts what it cannot read.
    buildProjections(store);
    const { totals } = withReadProbe(db, () => pageOf(list, store, { ...input, limit: LIMIT }));
    expect([...totals.bySql.keys()].filter((sql) => /^\s*SELECT COUNT\(\*\) AS count/u.test(sql))).toEqual([]);
  });
});
