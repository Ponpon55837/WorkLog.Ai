import { describe, expect, it, vi } from "vitest";
import { readConnectionDatabaseId } from "../../packages/storage/src/data-revision-cache.js";
import { cursorForRow, resumeCursor } from "../../packages/storage/src/query/keyset.js";
import { SESSION_LINKS_BY_WALK } from "../../packages/storage/src/query/keyset-specs.js";
import {
  LINK_READS,
  linkReadParameters,
  readBounded,
  type LinkCandidate,
} from "../../packages/storage/src/query/link-candidates.js";
import { vmStepsAvailable, withReadProbe } from "../../packages/storage/src/query/read-probe.js";
import { expectBoundedPlan } from "../helpers/query-plan.js";
import { at, copyRows, fixture, type Fixture } from "../helpers/repro-fixture.js";
import { useSequentialIds } from "../helpers/sequential-ids.js";

// These rules are about a spent meter, whatever the constant: at 1 the meter is the page's own limit, so small worlds
// reach it. link-candidate-limit.test.ts runs the real constant.
vi.mock("../../packages/storage/src/query/link-candidates.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  LINK_CANDIDATE_METER: 1,
}));

// 10 and 3,000 paused links ahead: the live links are the newest rows in both (useSequentialIds).
useSequentialIds();

// The one bounded candidate reader of a Session's links (review MF1-b; plan R2 and A2.3): one statement per endpoint,
// eligibility decided in Node, a meter on raw rows, the cursor at the last row decided.

type Kind = "live" | "voided" | "paused" | "removed";

/**
 * A hub Session and one link per entry of `kinds`, inserted in that order (so in `walk_seq` order), alternating the
 * direction (a link the hub made, then a link made to it) and, every three links, the relation, so all four ranges of
 * the live-link indexes (side, relation) hold links. "voided" links to a voided Session, "paused" to a Session of
 * a paused project, "removed" is a removed link.
 */
function seeded(kinds: readonly Kind[]): Fixture & { hub: string; others: string[] } {
  const f = fixture();
  const owner = f.project("links");
  const paused = f.project("paused");
  const hub = f.finalize(owner, "hub", { completedAt: at(0), files: [] });
  const template = f.db.prepare("SELECT * FROM sessions WHERE id = ?").get(hub) as Record<string, unknown>;
  const addSession = copyRows(f.db, "sessions", template);
  const addLink = copyRows(f.db, "session_links", {
    id: "",
    session_id: "",
    related_session_id: "",
    relation: "related",
    source: "web",
    created_at: at(1),
  });
  const others: string[] = [];
  f.db.exec("BEGIN");
  kinds.forEach((kind, index) => {
    const other = `o-${String(index).padStart(5, "0")}`;
    addSession({
      id: other,
      idempotency_key: other,
      project_id: kind === "paused" ? paused.id : owner.id,
      voided_at: kind === "voided" ? at(2) : null,
    });
    const made = index % 2 === 0;
    addLink({
      id: `l-${index}`,
      session_id: made ? hub : other,
      related_session_id: made ? other : hub,
      relation: Math.floor(index / 3) % 2 === 0 ? "related" : "continues",
      removed_at: kind === "removed" ? at(2) : null,
    });
    others.push(other);
  });
  f.db.exec("COMMIT");
  f.store.updateProject(paused.id, { status: "paused" });
  return { ...f, hub, others };
}

function page(f: Fixture, sessionId: string, limit: number, cursor?: string) {
  const result = f.store.listSessionLinks({ sessionId, limit, ...(cursor ? { cursor } : {}) });
  if (result.outcome !== "session_links_page") throw new Error(`Got ${result.outcome}.`);
  return result;
}

function nextCursorOf(result: { completeness: object }): string | undefined {
  return (result.completeness as { nextCursor?: string }).nextCursor;
}

function walk(f: Fixture, sessionId: string, limit: number) {
  const pages: Array<ReturnType<typeof page>> = [];
  let cursor: string | undefined;
  do {
    pages.push(page(f, sessionId, limit, cursor));
    cursor = nextCursorOf(pages.at(-1)!);
  } while (cursor !== undefined && pages.length < 10_000);
  return { pages, links: pages.flatMap((result) => result.items.map((item) => item.sessionId)) };
}

/** The complete query: the detail rule applied to every live link, in `walk_seq` order. */
function everyListed(f: Fixture, sessionId: string): string[] {
  return (
    f.db
      .prepare(
        `SELECT s.id FROM session_links l
           JOIN sessions s ON s.id = CASE WHEN l.session_id = ? THEN l.related_session_id ELSE l.session_id END
           JOIN projects p ON p.id = s.project_id
          WHERE (l.session_id = ? OR l.related_session_id = ?) AND l.removed_at IS NULL AND p.status = 'tracked'
          ORDER BY l.walk_seq`,
      )
      .all(sessionId, sessionId, sessionId) as Array<{ id: string }>
  ).map((row) => row.id);
}

function linkReadTotals(f: Fixture, run: () => void) {
  const { totals } = withReadProbe(f.db, run);
  const ofLinks = [...totals.bySql.entries()].filter(([sql]) => /FROM session_links l/.test(sql));
  // The first page's total counts every link of the Session, in a statement of its own.
  const [counts, reads] = [true, false].map((counting) => ofLinks.filter(([sql]) => /COUNT\(/.test(sql) === counting));
  return {
    statements: totals.statements,
    countStatements: counts!.reduce((sum, [, entry]) => sum + entry.executions, 0),
    linkStatements: reads!.length,
    rows: reads!.reduce((sum, [, entry]) => sum + entry.rows, 0),
    vmSteps: vmStepsAvailable() ? reads!.reduce((sum, [, entry]) => sum + entry.vmSteps!, 0) : undefined,
  };
}

describe("one page's candidate work", () => {
  for (const limit of [1, 5]) {
    it(`reads at most limit + 1 links at limit ${limit}, with 10 and with 3,000 paused links ahead of the live one`, () => {
      const measured = [10, 3_000].map((paused) => {
        const f = seeded([...Array<Kind>(paused).fill("paused"), "live"]);
        let result: ReturnType<typeof page> | undefined;
        const totals = linkReadTotals(f, () => {
          result = page(f, f.hub, limit);
        });
        expect(result!.items).toEqual([]);
        expect(result!.completeness).toMatchObject({ state: "partial", reason: "work_budget" });
        return totals;
      });
      for (const totals of measured) {
        expect([totals.linkStatements, totals.countStatements]).toEqual([1, 1]);
        expect(totals.rows).toBeLessThanOrEqual(limit + 1);
      }
      expect(measured[1]!.statements).toBe(measured[0]!.statements);
      expect(measured[1]!.rows).toBe(measured[0]!.rows);
      // The rows a page pulls hide nothing: SQLite's own steps are the same with 3,000 paused links ahead (Node 26.8+).
      if (vmStepsAvailable()) expect(measured[1]!.vmSteps).toBe(measured[0]!.vmSteps);
    });
  }

  it("walks 3,000 ineligible links in empty pages with cursors, then lists the live one and ends", () => {
    const f = seeded([...Array<Kind>(3_000).fill("paused"), "live"]);
    const budget = 100;
    const { pages, links } = walk(f, f.hub, budget);
    expect(pages).toHaveLength(Math.ceil(3_000 / budget) + 1);
    expect(pages.slice(0, -1).every((result) => result.items.length === 0 && nextCursorOf(result))).toBe(true);
    expect(links).toEqual([f.others.at(-1)]);
    expect(pages.at(-1)!.completeness).toEqual({ state: "complete" });
  });

  it("gives two pages of one and then the end at limit 1 with two live links, never a stall", () => {
    const f = seeded(["live", "paused", "live"]);
    const first = page(f, f.hub, 1);
    expect(first.items.map((item) => item.sessionId)).toEqual([f.others[0]]);
    // The second live link was looked at only after the page filled: the next page starts with the paused one.
    const second = page(f, f.hub, 1, nextCursorOf(first));
    expect(second.items).toEqual([]);
    expect(second.completeness).toMatchObject({ state: "partial", reason: "work_budget" });
    const third = page(f, f.hub, 1, nextCursorOf(second));
    expect(third.items.map((item) => item.sessionId)).toEqual([f.others[2]]);
    expect(third.completeness).toEqual({ state: "complete" });
  });

  it("lists the live link looked at after a full page as the first row of the next page", () => {
    const f = seeded(["live", "live", "live"]);
    const first = page(f, f.hub, 2);
    expect(first.completeness).toMatchObject({ state: "partial", reason: "page_limit" });
    expect(page(f, f.hub, 2, nextCursorOf(first)).items.map((item) => item.sessionId)).toEqual([f.others[2]]);
  });
});

describe("what a walk returns", () => {
  const kinds: Kind[] = Array.from(
    { length: 90 },
    (_, index) => (["live", "voided", "paused", "removed"] as const)[(index * 7) % 4]!,
  );

  for (const limit of [1, 7, 50]) {
    it(`equals the complete query at limit ${limit}, flagging voided Sessions, in both directions`, () => {
      const f = seeded(kinds);
      const { links, pages } = walk(f, f.hub, limit);
      expect(links).toEqual(everyListed(f, f.hub));
      const items = pages.flatMap((result) => result.items);
      expect(items.filter((item) => item.voided).length).toBe(kinds.filter((kind) => kind === "voided").length);
      expect(new Set(items.map((item) => item.relation))).toEqual(new Set(["related", "continued_by", "continues"]));
    });
  }

  it("writes no Session id or time into a cursor, only the position", () => {
    const f = seeded(["paused", "paused", "live"]);
    const first = page(f, f.hub, 2);
    const decoded = Buffer.from(nextCursorOf(first)!, "base64url").toString("utf8");
    for (const other of f.others) expect(decoded).not.toContain(other);
    expect(decoded).not.toMatch(/\d{4}-\d{2}-\d{2}T/);
    const walkSeq = (f.db.prepare("SELECT walk_seq FROM session_links WHERE id = 'l-1'").get() as { walk_seq: number })
      .walk_seq;
    expect(JSON.parse(decoded).at(-1)).toBe(walkSeq);
  });

  it("refuses a cursor of another read mode as other_query", () => {
    const f = seeded(["live", "live"]);
    const scope = { databaseId: readConnectionDatabaseId(f.db) };
    const cursor = cursorForRow(
      SESSION_LINKS_BY_WALK,
      { walk_seq: 1 },
      { filter: { sessionId: f.hub, mode: "live" } },
      scope,
    );
    expect(f.store.listSessionLinks({ sessionId: f.hub, cursor })).toEqual({
      outcome: "invalid_cursor",
      reason: "other_query",
    });
  });
});

describe("the candidate statements' SQLite work (Node 26.8+)", () => {
  /** VM steps of pulling `rows` rows of `sql`, and the rows pulled, with `paused` paused links ahead of the live ones. */
  function pull(paused: number, sql: (read: keyof typeof LINK_READS) => string, read: keyof typeof LINK_READS) {
    const f = seeded([...Array<Kind>(paused).fill("paused"), ...Array<Kind>(12).fill("live")]);
    const { totals } = withReadProbe(f.db, () => {
      let pulled = 0;
      for (const row of f.db.prepare(sql(read)).iterate(...linkReadParameters(read, f.hub, 0))) {
        void row;
        if ((pulled += 1) === 6) break;
      }
    });
    return { rows: totals.rows, vmSteps: totals.vmSteps };
  }

  // Replaces bench/vmsteps (Python's progress handler on the same statement text): six rows of the links page (four
  // ranges) and of the related read (two) cost the same steps at 10 and 3,000 paused links ahead.
  it.runIf(vmStepsAvailable())("takes the same steps for six rows at 10 and 3,000 paused links ahead", () => {
    for (const read of ["all", "related"] as const) {
      const few = pull(10, (name) => LINK_READS[name], read);
      const many = pull(3_000, (name) => LINK_READS[name], read);
      expect(many, read).toEqual(few);
    }
  });

  it.runIf(vmStepsAvailable())("sees the walk a status test above the LIMIT would hide behind the same rows", () => {
    const filtered = (name: keyof typeof LINK_READS) =>
      `SELECT * FROM (${LINK_READS[name]}) WHERE project_status = 'tracked'`;
    const few = pull(10, filtered, "all");
    const many = pull(3_000, filtered, "all");
    expect(many.rows).toBe(few.rows);
    expect(many.vmSteps!).toBeGreaterThan(10 * few.vmSteps!);
  });
});

describe("the candidate statements", () => {
  const reads = Object.keys(LINK_READS) as Array<keyof typeof LINK_READS>;
  /** The live links of the hub in a read, counted straight from each index range it is made of. */
  const RANGES = {
    all: [
      ["session_id", "continues"],
      ["session_id", "related"],
      ["related_session_id", "continues"],
      ["related_session_id", "related"],
    ],
    parents: [["session_id", "continues"]],
    related: [
      ["session_id", "related"],
      ["related_session_id", "related"],
    ],
  } as const;

  it("return every entry of their index ranges, so SQLite rejects nothing it reads", () => {
    const f = seeded(
      Array.from({ length: 60 }, (_, index) => (["live", "voided", "paused", "removed"] as const)[index % 4]!),
    );
    // Links of other Sessions in the same indexes, outside the hub's ranges.
    f.store.linkSessions(
      {
        sessionId: f.others[0]!,
        relatedSessionId: f.others[4]!,
        relation: "related",
        linked: true,
      },
      "agent",
    );
    const count = (side: string, relation: string, after: number) =>
      (
        f.db
          .prepare(
            `SELECT COUNT(*) AS total FROM session_links
                INDEXED BY ${side === "session_id" ? "idx_session_links_from_walk" : "idx_session_links_to_walk"}
              WHERE ${side} = ? AND relation = ? AND removed_at IS NULL AND walk_seq > ?`,
          )
          .get(f.hub, relation, after) as { total: number }
      ).total;
    for (const read of reads) {
      for (const after of [0, 20]) {
        const rows = f.db
          .prepare(LINK_READS[read])
          .all(...linkReadParameters(read, f.hub, after)) as unknown as LinkCandidate[];
        const expected = RANGES[read].reduce((sum, [side, relation]) => sum + count(side, relation, after), 0);
        expect(rows.length, read).toBe(expected);
        expect(expected, read).toBeGreaterThan(0);
        expect(rows.map((row) => row.walk_seq)).toEqual(rows.map((row) => row.walk_seq).sort((a, b) => a - b));
      }
    }
  });

  it("search one live-link index range per (side, relation) and sort nothing", () => {
    const f = seeded(Array<Kind>(200).fill("live"));
    for (const read of reads) {
      const call = { sql: LINK_READS[read], parameters: linkReadParameters(read, f.hub, 0) };
      const facts = expectBoundedPlan(f.db, call, undefined, read);
      const searches = facts.ranges.filter((range) => /^idx_session_links_(from|to)_walk$/.test(range.index));
      expect(searches, `${read}: ${facts.detail}`).toHaveLength(RANGES[read].length);
      for (const range of searches) expect(range.columns.slice(1)).toEqual(["relation", "walk_seq"]);
    }
  });
});

describe("readBounded", () => {
  /** A stream of positions that counts the rows pulled from it and whether it was closed. */
  const rows = (values: number[]) => {
    const source = values.map((walk_seq) => ({ walk_seq }))[Symbol.iterator]();
    const stream: Iterator<{ walk_seq: number }> & { pulled: number; closed: boolean } = {
      pulled: 0,
      closed: false,
      next() {
        stream.pulled += 1;
        return source.next();
      },
      return() {
        stream.closed = true;
        return { done: true as const, value: undefined };
      },
    };
    return stream;
  };
  const passOver = () => undefined;

  it("draws every stream of a request from one meter, and reads nothing once it is spent", () => {
    const meter = { remaining: 5 };
    const first = readBounded(rows([1, 2, 3]), { accept: passOver, limit: 10, meter });
    const second = readBounded(rows([4, 5, 6, 7]), { accept: passOver, limit: 10, meter });
    expect(first).toEqual({ state: "ended", items: [], last: { walk_seq: 3 } });
    // Two rows decided, one more looked at to tell there is more.
    expect(second).toEqual({ state: "more", items: [], last: { walk_seq: 5 } });
    expect(meter.remaining).toBe(0);
    const spent = rows([8]);
    expect(readBounded(spent, { accept: passOver, limit: 10, meter })).toEqual({ state: "not_read", items: [] });
    expect(spent.pulled).toBe(0);
    expect(spent.closed).toBe(true);
  });

  it("stops at the limit, looks at one more row without deciding it, and always names the last row decided", () => {
    const stream = rows([1, 2, 3, 4]);
    const meter = { remaining: 10 };
    expect(readBounded(stream, { accept: (row) => row.walk_seq, limit: 2, meter })).toEqual({
      state: "more",
      items: [1, 2],
      last: { walk_seq: 2 },
    });
    expect(stream.pulled).toBe(3);
    expect(meter.remaining).toBe(8);
    expect(() => readBounded(rows([1]), { accept: passOver, limit: 0, meter })).toThrow(RangeError);
  });
});

describe("a resumed page", () => {
  it("must move past the position it was asked to resume from", () => {
    const f = seeded(["live"]);
    const scope = { databaseId: readConnectionDatabaseId(f.db) };
    const query = { filter: { sessionId: f.hub, mode: "detail" } };
    expect(() => resumeCursor(SESSION_LINKS_BY_WALK, { walk_seq: 7 }, [7], query, scope)).toThrow(/did not move/);
    expect(() => resumeCursor(SESSION_LINKS_BY_WALK, { walk_seq: 6 }, [7], query, scope)).toThrow(/did not move/);
    expect(resumeCursor(SESSION_LINKS_BY_WALK, { walk_seq: 8 }, [7], query, scope)).toEqual(
      cursorForRow(SESSION_LINKS_BY_WALK, { walk_seq: 8 }, query, scope),
    );
  });
});
