// The work limit of a page of links (#659): a page may decide max(limit, LINK_CANDIDATE_METER) candidates, so its work
// stops growing with the links of a Session, and the walk still yields what the links and Sessions say, page by page.
import { describe, expect, it } from "vitest";
import type { Completeness } from "../../packages/core/src/index.js";
import { LINK_CANDIDATE_METER } from "../../packages/storage/src/query/link-candidates.js";
import { vmStepsAvailable, withReadProbe } from "../../packages/storage/src/query/read-probe.js";
import { copyRows, fixture, type Fixture } from "../helpers/repro-fixture.js";

const RANGE = { from: "2031-03-01", to: "2031-03-31", timeZone: "UTC" } as const;
const minute = (index: number) => new Date(Date.UTC(2031, 2, 2) + index * 60_000).toISOString();
/** Seeding 20,000 links takes seconds, more on a loaded machine. */
const SEEDED = { timeout: 120_000 };
const LINK_STATEMENT = /\bsession_links l\b/;

type Reason = "voided" | "paused" | "other-project" | "after-range" | "before-range";

/**
 * A hub that `size` neighbours continue (so the hub receives every link). Each neighbour is ineligible for `reason`,
 * except every `eligibleEvery`-th one (none for 0). The hub is the older end of an eligible link; a `before-range`
 * neighbour is older than a hub that is then the newer end.
 */
function world(reason: Reason, size: number, eligibleEvery: number) {
  const f = fixture();
  const main = f.project("main");
  const elsewhere = f.project("elsewhere");
  const hub = f.finalize(main, "hub", { completedAt: minute(100), files: [] });
  const template = f.db.prepare("SELECT * FROM sessions WHERE id = ?").get(hub) as Record<string, unknown>;
  const addSession = copyRows(f.db, "sessions", template);
  const addLink = copyRows(f.db, "session_links", {
    id: "",
    session_id: "",
    related_session_id: hub,
    relation: "continues",
    source: "agent",
    created_at: minute(0),
  });
  f.db.exec("BEGIN");
  for (let index = 0; index < size; index += 1) {
    const id = `n-${String(index).padStart(6, "0")}`;
    const eligible = eligibleEvery > 0 && index % eligibleEvery === 0;
    const outside = !eligible && (reason === "paused" || reason === "other-project");
    let completedAt = minute(200 + index);
    if (!eligible && reason === "after-range") completedAt = "2031-04-05T00:00:00.000Z";
    if (!eligible && reason === "before-range") completedAt = "2031-02-05T00:00:00.000Z";
    addSession({
      id,
      idempotency_key: id,
      project_id: outside ? elsewhere.id : main.id,
      completed_at: completedAt,
      started_at: null,
      voided_at: !eligible && reason === "voided" ? completedAt : null,
    });
    addLink({ id: `l-${id}`, session_id: id });
  }
  f.db.exec("COMMIT");
  if (reason === "paused") f.store.updateProject(elsewhere.id, { status: "paused" });
  return { f, main: main.id, hub };
}

/** The other ends of the hub's links a reader keeps, in walk order, from table scans that use no link index. */
function reference(f: Fixture, hub: string, keep: (row: Record<string, string | null>) => boolean): string[] {
  const rows = f.db
    .prepare(
      `SELECT l.session_id AS id, l.walk_seq, s.voided_at, s.completed_at, s.project_id, p.status
         FROM session_links l NOT INDEXED
         JOIN sessions s ON s.id = l.session_id JOIN projects p ON p.id = s.project_id
        WHERE l.related_session_id = ? AND l.removed_at IS NULL ORDER BY l.walk_seq`,
    )
    .all(hub) as Array<Record<string, string | null>>;
  return rows.filter(keep).map((row) => row.id!);
}

function cursorOf(completeness: Completeness): string | undefined {
  return completeness.state === "partial" && "nextCursor" in completeness ? completeness.nextCursor : undefined;
}

/** Walks `read` to its end and returns what each page listed; a walk that does not end fails. */
function walk(read: (cursor?: string) => { ids: string[]; completeness: Completeness }): string[][] {
  const pages: string[][] = [];
  let cursor: string | undefined;
  do {
    const page = read(cursor);
    pages.push(page.ids);
    cursor = cursorOf(page.completeness);
    expect(pages.length).toBeLessThanOrEqual(100);
  } while (cursor !== undefined);
  return pages;
}

function linksPages(f: Fixture, hub: string) {
  return walk((cursor) => {
    const page = f.store.listSessionLinks({ sessionId: hub, cursor });
    if (page.outcome !== "session_links_page") throw new Error(`Unexpected ${page.outcome}`);
    return { ids: page.items.map((item) => item.sessionId), completeness: page.completeness };
  });
}

function timelinePages(f: Fixture, projectId: string, hub: string) {
  return walk((cursor) => {
    const page = f.store.getTimeline({ ...RANGE, projectId, cursor });
    if (page.outcome !== "timeline") throw new Error(`Unexpected ${page.outcome}`);
    expect(page.links.every((link) => link.relatedSessionId === hub)).toBe(true);
    return { ids: page.links.map((link) => link.sessionId), completeness: page.completeness };
  });
}

/** VM steps and rows of the link statements of one request; those that count the links, for a total, stand apart. */
function linkWork(f: Fixture, request: () => unknown) {
  const { totals } = withReadProbe(f.db, request);
  const ofLinks = [...totals.bySql].filter(([sql]) => LINK_STATEMENT.test(sql));
  const [counts, reads] = [true, false].map((counting) =>
    ofLinks.filter(([sql]) => /COUNT\(/.test(sql) === counting).map(([, statement]) => statement),
  );
  const steps = (statements: typeof counts) => statements!.reduce((sum, { vmSteps }) => sum + (vmSteps ?? 0), 0);
  return {
    rows: reads!.reduce((sum, statement) => sum + statement.rows, 0),
    vmSteps: steps(reads),
    countSteps: steps(counts),
  };
}

const firstLinksPage = ({ f, hub }: ReturnType<typeof world>) =>
  linkWork(f, () => f.store.listSessionLinks({ sessionId: hub }));
const firstTimelinePage = ({ f, main }: ReturnType<typeof world>) =>
  linkWork(f, () => f.store.getTimeline({ ...RANGE, projectId: main }));

describe.each([0, 100])("links of a paused project on the links page (one eligible in %i)", SEEDED, (every) => {
  it.each([1_000, 20_000])("yields %i links' eligible ends in ceil(N / K) pages", (size) => {
    const { f, hub } = world("paused", size, every);
    const pages = linksPages(f, hub);
    expect(pages).toHaveLength(Math.ceil(size / LINK_CANDIDATE_METER));
    expect(pages.flat()).toEqual(reference(f, hub, (row) => row.status === "tracked"));
  });

  it.runIf(vmStepsAvailable())("takes no more steps in one request at 20,000 links than at 4,000", () => {
    const small = firstLinksPage(world("paused", 4_000, every));
    const large = firstLinksPage(world("paused", 20_000, every));
    expect(large.rows).toBe(small.rows);
    expect(large.vmSteps).toBeLessThanOrEqual(small.vmSteps * 1.01);
    // The first page says how many links there are: one count, at most 15 steps a link.
    expect(small.countSteps).toBeGreaterThan(0);
    expect(large.countSteps - small.countSteps).toBeLessThanOrEqual(15 * 16_000);
  });
});

describe.each(["voided", "paused", "other-project", "after-range", "before-range"] as const)(
  "%s neighbours of a hub on the timeline",
  SEEDED,
  (reason) => {
    describe.each([0, 100])("one eligible in %i", (every) => {
      it.each([1_000, 20_000])("yields %i links' eligible ends in bounded pages", (size) => {
        const { f, main, hub } = world(reason, size, every);
        const pages = timelinePages(f, main, hub);
        const eligible = reference(
          f,
          hub,
          (row) =>
            row.voided_at === null &&
            row.project_id === main &&
            row.completed_at! >= "2031-03-01" &&
            row.completed_at! < "2031-04-01",
        );
        expect(eligible).toHaveLength(every === 0 ? 0 : size / every);
        // An eligible neighbour is a Session of the stream too: its own link to the hub is a candidate of its own.
        expect(pages).toHaveLength(Math.ceil((size + eligible.length) / LINK_CANDIDATE_METER));
        expect(pages.flat()).toEqual(eligible);
      });

      it.runIf(vmStepsAvailable())("takes no more steps in one request at 20,000 links than at 4,000", () => {
        const small = firstTimelinePage(world(reason, 4_000, every));
        const large = firstTimelinePage(world(reason, 20_000, every));
        // Eligible neighbours are anchors of the page, more of them in the larger world, up to the page limit.
        expect(large.vmSteps).toBeLessThanOrEqual(small.vmSteps * (every === 0 ? 1.01 : 1.25));
      });
    });
  },
);

describe("a voided neighbour across the five readers of links", () => {
  it("is listed with its mark on the links page and by no other reader", () => {
    const f = fixture();
    const owner = f.project("readers");
    const done = (key: string, day: number) => f.finalize(owner, key, { completedAt: minute(day * 1_440), files: [] });
    const voided = done("shelf", 1);
    const live = done("drawer", 2);
    const beyond = f.finalize(f.project("annex"), "cabinet", { completedAt: minute(3 * 1_440), files: [] });
    const hub = done("quartz-relay-alignment", 4);
    const link = (from: string, to: string) =>
      f.store.linkSessions({ sessionId: from, relatedSessionId: to, relation: "continues", linked: true }, "agent");
    link(hub, voided);
    link(hub, live);
    link(beyond, voided);
    f.db.prepare("UPDATE sessions SET voided_at = completed_at WHERE id = ?").run(voided);

    const page = f.store.getSessionDetail(hub)!.links.items;
    expect(page.map((item) => [item.sessionId, item.voided === true])).toEqual([
      [voided, true],
      [live, false],
    ]);

    const timeline = f.store.getTimeline({ ...RANGE, projectId: owner.id });
    if (timeline.outcome !== "timeline") throw new Error("Expected a timeline.");
    expect(timeline.links.map((item) => item.relatedSessionId)).toEqual([live]);

    const graph = f.store.getGraph({ projectId: owner.id }) as unknown as { edges: unknown[] };
    expect(JSON.stringify(graph.edges)).toContain(live);
    expect(JSON.stringify(graph.edges)).not.toContain(voided);

    // Across projects no project node joins the two ends, so only the voided Session could.
    const path = f.store.getGraphPath({ from: `session:${hub}`, to: `session:${beyond}` });
    expect(path).toMatchObject({ found: false, completeness: { state: "complete" } });

    const context = f.store.getContext(owner.root, { task: "quartz relay alignment" });
    expect(JSON.stringify(context)).toContain(hub);
    expect(JSON.stringify(context)).not.toContain(voided);
  });
});
