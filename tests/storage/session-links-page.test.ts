import { describe, expect, it } from "vitest";
import type { SessionLinkRecord } from "../../packages/core/src/index.js";
import { withReadProbe } from "../../packages/storage/src/query/read-probe.js";
import { applySchemaMigrations } from "../../packages/storage/src/schema-migrations.js";
import { expectBoundedPlan } from "../helpers/query-plan.js";
import { at, copyRows, fixture, type Fixture } from "../helpers/repro-fixture.js";
import { undoMigrationsAfter } from "../helpers/schema-migration-fixture.js";

const INCOMING = 130;

/**
 * One Session (`hub`) that many later Sessions continue, plus links it made itself. Link `l-5` was removed, `l-7` points
 * from a Session of a paused project, and the link times interleave the two directions.
 */
function seeded(): Fixture & { hub: string; live: string[] } {
  const f = fixture();
  const owner = f.project("links");
  const paused = f.project("paused");
  const hub = f.finalize(owner, "hub", { completedAt: at(0), files: ["src/hub.ts"] });
  const template = f.db.prepare("SELECT * FROM sessions WHERE id = ?").get(hub) as Record<string, unknown>;
  const addSession = copyRows(f.db, "sessions", template);
  const addLink = copyRows(f.db, "session_links", {
    id: "",
    session_id: "",
    related_session_id: "",
    relation: "continues",
    source: "agent",
    created_at: at(0),
  });
  const live: string[] = [];
  f.db.exec("BEGIN");
  for (let index = 0; index < INCOMING + 3; index += 1) {
    const other = `s-${String(index).padStart(3, "0")}`;
    addSession({ id: other, idempotency_key: other, project_id: index === 7 ? paused.id : owner.id });
    const outgoing = index >= INCOMING;
    addLink({
      id: `l-${index}`,
      session_id: outgoing ? hub : other,
      related_session_id: outgoing ? other : hub,
      relation: outgoing ? "related" : "continues",
      // Outgoing links fall between incoming ones in time, so a page interleaves the two streams.
      created_at: at(1, 0).replace("T00", `T${String((index * 7) % 24).padStart(2, "0")}`),
    });
    if (index !== 5 && index !== 7) live.push(other);
  }
  f.db.prepare("UPDATE session_links SET removed_at = ?, changed_at = ? WHERE id = 'l-5'").run(at(2), at(2));
  f.db.exec("COMMIT");
  f.store.updateProject(paused.id, { status: "paused" });
  return { ...f, hub, live };
}

function walk(f: Fixture, hub: string, limit: number): { links: SessionLinkRecord[]; pages: number } {
  const first = f.store.getSessionDetail(hub)!.links;
  const links = [...first.items];
  let completeness = first.completeness;
  let pages = 1;
  while (completeness.state === "partial" && "nextCursor" in completeness) {
    const page = f.store.listSessionLinks({ sessionId: hub, cursor: completeness.nextCursor, limit });
    if (page.outcome !== "session_links_page") throw new Error(`Unexpected ${page.outcome}`);
    links.push(...page.items);
    completeness = page.completeness;
    pages += 1;
  }
  return { links, pages };
}

describe("a Session's links as an embedded page", () => {
  it("pages every live link of a tracked project once, in walk_seq order", () => {
    const f = seeded();
    const { links, pages } = walk(f, f.hub, 40);
    // Each page decides `limit` live links; the paused project's link is decided and not listed.
    expect(pages).toBe(1 + Math.ceil((f.live.length + 1 - 50) / 40));
    expect(new Set(links.map((link) => link.sessionId)).size).toBe(links.length);
    expect(links.map((link) => link.sessionId).sort()).toEqual([...f.live].sort());
    const made = new Map(
      (
        f.db.prepare("SELECT session_id, related_session_id, walk_seq FROM session_links").all() as Array<{
          session_id: string;
          related_session_id: string;
          walk_seq: number;
        }>
      ).map((row) => [row.session_id === f.hub ? row.related_session_id : row.session_id, row.walk_seq]),
    );
    // Arrival order, not creation time: the seeded times interleave the two directions out of insert order.
    const keys = links.map((link) => made.get(link.sessionId)!);
    expect(keys).toEqual([...keys].sort((left, right) => left - right));
    expect(links.filter((link) => link.relation === "related")).toHaveLength(3);
    expect(links.filter((link) => link.relation === "continued_by")).toHaveLength(f.live.length - 3);
  });

  it("reads a page of links, not every link, through the four ranges of the two live-link indexes in one statement", () => {
    const f = seeded();
    const read = withReadProbe(f.db, () => f.store.getSessionDetail(f.hub));
    // The paused project's link among the first 50 is decided and not listed; the page goes on to its 50th listed link.
    expect(read.value!.links.items).toHaveLength(50);
    expect(read.value!.links.completeness).toMatchObject({ state: "partial", reason: "page_limit" });
    const linkReads = [...read.totals.bySql.entries()].filter(([sql]) => /FROM session_links l/.test(sql));
    // The page, and the count of what all pages hold.
    expect(linkReads).toHaveLength(2);
    const [sql, totals] = linkReads.find(([text]) => !/COUNT\(/.test(text))!;
    // The 51 links decided and the one read to tell the end.
    expect(totals).toMatchObject({ executions: 1, rows: 52 });
    expect(read.totals.unbounded).toEqual([]);
    const facts = expectBoundedPlan(f.db, { sql, parameters: ["x", 0, "x", 0] }, undefined);
    const searches = facts.ranges.filter((range) => /^idx_session_links_(from|to)_walk$/.test(range.index));
    expect(searches, facts.detail).toHaveLength(4);
    for (const range of searches) expect(range.columns.slice(1)).toEqual(["relation", "walk_seq"]);
  });

  it("answers a link write with the first page and with how many links all its pages hold", () => {
    const f = seeded();
    const [voided, first] = f.live as [string, string, ...string[]];
    f.store.setSessionVoid({ sessionId: voided, voided: true, reason: "Recorded twice." });
    const ask = () => {
      const result = f.store.linkSessions({ sessionId: f.hub, relatedSessionId: first, linked: true }, "agent");
      if (result.outcome !== "session_link_updated") throw new Error(`Unexpected ${result.outcome}`);
      return result.links;
    };
    // A removed link and one to a paused project are on no page, a voided Session is on one.
    const page = ask();
    const { total } = page;
    expect(page).toEqual(f.store.getSessionDetail(f.hub)!.links);
    expect(page.items).toHaveLength(50);
    expect(total).toBe(f.live.length);
    expect(total).toBe(walk(f, f.hub, 40).links.length);

    const counted = withReadProbe(f.db, ask).totals.bySql;
    const [sql] = [...counted.keys()].filter((text) => /SELECT COUNT\(\*\) FROM session_links l/.test(text));
    const facts = expectBoundedPlan(f.db, { sql: sql!, parameters: [f.hub, f.hub] }, undefined);
    expect(facts.ranges.map((range) => range.index).sort(), facts.detail).toEqual(
      expect.arrayContaining(["idx_session_links_from_walk", "idx_session_links_to_walk"]),
    );
  });

  it("continues through the Agent read and refuses a cursor of another Session", () => {
    const f = seeded();
    const first = f.store.getSessionDetail(f.hub)!.links;
    if (first.completeness.state !== "partial" || !("nextCursor" in first.completeness))
      throw new Error("Expected more.");
    const next = f.store.getSessionDetailForAgent({ sessionId: f.hub, linksCursor: first.completeness.nextCursor });
    expect(next).toMatchObject({ outcome: "session_links_page", sessionId: f.hub });
    if (next?.outcome !== "session_links_page") throw new Error("Expected links.");
    expect(new Set(next.items.map((link) => link.checkout))).toEqual(new Set(["unknown"]));
    const other = f.store.listSessionLinks({ sessionId: "s-000", cursor: first.completeness.nextCursor });
    expect(other).toMatchObject({ outcome: "invalid_cursor", reason: "other_query" });
    expect(f.store.listSessionLinks({ sessionId: "missing" })).toEqual({ outcome: "not_found", sessionId: "missing" });
  });

  it("adds the ordered list indexes on upgrade from schema 51 (the link ones as migration 54 replaces them)", () => {
    const f = fixture();
    const names = () =>
      (
        f.db
          .prepare(
            `SELECT name FROM sqlite_master WHERE type = 'index'
               AND name IN ('idx_session_links_from_walk', 'idx_session_links_to_walk', 'idx_projects_status_updated',
                            'idx_projects_status_id', 'idx_snapshots_session_captured')`,
          )
          .all() as Array<{ name: string }>
      )
        .map((row) => row.name)
        .sort();
    undoMigrationsAfter(f.db, 51);
    expect(names()).toEqual([]);
    f.db.exec("BEGIN IMMEDIATE");
    applySchemaMigrations(f.db, { timeHashes: null });
    f.db.exec("COMMIT");
    expect(names()).toHaveLength(5);
  });
});
