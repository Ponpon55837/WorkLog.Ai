// What a read costs does not follow the answered update requests, which are kept for good: they lie behind
// `answered_by` in both indexes, so a read seeks to the waiting ones of its page or project (#609).
import type { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it } from "vitest";
import { buildProjections } from "../helpers/build-projections.js";
import { observeReads, type ObservedRead } from "../helpers/observe-reads.js";
import { holdClock, PageComputer, SLUG } from "../helpers/page-request-world.js";

const FEW = 10;
const MANY = 10_000;
/** Two requests over the ten a page is listed with. */
const MORE_THAN_SHOWN = 11;

const READS: Record<string, (computer: PageComputer) => object> = {
  "the page list": (c) => c.store.listKnowledgePages({ projectRoot: c.root }),
  "the paged list": (c) => c.store.listKnowledgePagesByCursor({ projectRoot: c.root }),
  "the reminders": (c) => c.store.getAttention(),
  "the reminders of one project": (c) => c.store.getAttention({ projectId: c.projectId }),
  "the start-of-work context": (c) => c.store.getContext(c.root),
  "an Agent's read": (c) => c.read(),
  "an Agent's focused read": (c) => c.read({ headings: ["Rules"] }),
};

let computer: PageComputer;

/** Brings the page to `total` old requests, half of them newer than the waiting one: answered, or waiting as well. */
function oldRequests(db: DatabaseSync, total: number, answer: "done" | null = "done"): void {
  db.prepare(
    `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?)
     INSERT INTO knowledge_page_update_requests (id, page_id, project_id, requested_at, answered_by)
     SELECT 'old-' || i, k.id, k.project_id, strftime('%Y-%m-%dT%H:%M:%fZ', '2030-01-01', ((i % 2 * 2 - 1) * i) || ' minutes'), ?
     FROM n, knowledge_pages k WHERE k.slug = ?
     ON CONFLICT DO NOTHING`,
  ).run(total, answer, SLUG);
}

const requestReads = (reads: ObservedRead[]) =>
  reads.filter(({ sql }) => sql.includes("knowledge_page_update_requests"));

beforeEach(() => {
  holdClock();
  computer = PageComputer.withProject().writePage();
  computer.request();
});

describe.each([true, false])("reads of a page with answered update requests, its state built: %s", (built) => {
  const project = () => (built ? buildProjections(computer.store) : undefined);

  it.each(Object.entries(READS))("%s: 10,000 answered cost the rows and steps of 10", (_, read) => {
    const db = computer.store.databaseHandle;
    // Twice, as the queue the projections keep of the last change is read too: both measures follow a second change.
    for (const total of [FEW - 1, FEW]) {
      oldRequests(db, total);
      project();
    }
    const few = observeReads(db, () => read(computer)).reads;
    oldRequests(db, MANY);
    project();
    expect(db.prepare("SELECT COUNT(*) AS n FROM knowledge_page_update_requests").get()).toEqual({ n: MANY + 2 });
    const many = observeReads(db, () => read(computer)).reads;

    expect(many.map(({ sql, rows }) => [sql, rows])).toEqual(few.map(({ sql, rows }) => [sql, rows]));
    // Each statement alone: a sum could hide one that grows. Node 24 counts no steps.
    if (few[0]!.vmSteps !== undefined) {
      expect(many.map(({ vmSteps }) => vmSteps)).toEqual(few.map(({ vmSteps }) => vmSteps));
    }
  });
});

describe("a page with answered update requests", () => {
  it("reads the waiting requests of its page alone when one is answered", () => {
    const db = computer.store.databaseHandle;
    const settle = () => {
      computer.request();
      const page = computer.page();
      return requestReads(observeReads(db, () => computer.webAnswer(page, "checked")).reads);
    };
    oldRequests(db, FEW);
    settle();
    const few = settle();
    oldRequests(db, MANY);
    const many = settle();
    expect(few.length).toBeGreaterThan(0);
    expect(many.map(({ rows, vmSteps }) => [rows, vmSteps])).toEqual(few.map(({ rows, vmSteps }) => [rows, vmSteps]));
  });
});

describe("a page with very many waiting update requests", () => {
  it("lists it for the steps of the most it shows, and says there are more", () => {
    const db = computer.store.databaseHandle;
    const list = () => {
      const { result, reads } = observeReads(db, () =>
        computer.store.listKnowledgePages({ projectRoot: computer.root }),
      );
      return { page: "items" in result ? result.items[0] : undefined, reads: requestReads(reads) };
    };
    oldRequests(db, MORE_THAN_SHOWN, null);
    list();
    const few = list();
    oldRequests(db, MANY, null);
    const many = list();

    expect(few.reads.length).toBeGreaterThan(0);
    expect(many.reads.map(({ rows, vmSteps }) => [rows, vmSteps])).toEqual(
      few.reads.map(({ rows, vmSteps }) => [rows, vmSteps]),
    );
    expect(many.page).toMatchObject({ moreUpdateRequests: true });
    expect(many.page?.updateRequests).toHaveLength(few.page!.updateRequests!.length);
  });
});
