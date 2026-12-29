import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { linkSessionsInputSchema } from "../../packages/schema/src/index.js";
import type { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { at, fixture } from "../helpers/repro-fixture.js";

type Relation = "continues" | "related";
type Existing = "none" | "related" | "a continues b" | "b continues a";
type Call = "a, b" | "b, a";

const EXISTING: readonly Existing[] = ["none", "related", "a continues b", "b continues a"];
const CALLS: readonly Call[] = ["a, b", "b, a"];
const CELLS = EXISTING.flatMap((existing) => CALLS.map((call) => ({ existing, call })));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2030, 0, 1));
});

afterEach(() => {
  vi.useRealTimers();
});

function tick(): void {
  vi.setSystemTime(Date.now() + 60_000);
}

/** One call as an Agent or the API makes it: through the input schema, `relation` only where it is sent. */
function send(store: WorkIntelligenceStore, sessionId: string, relatedSessionId: string, relation?: Relation) {
  tick();
  const input = linkSessionsInputSchema.parse({ sessionId, relatedSessionId, ...(relation ? { relation } : {}) });
  const result = store.linkSessions(input);
  if (result.outcome !== "session_link_updated") throw new Error(`Expected a link, got ${result.outcome}.`);
  return result;
}

/** Every row of every table, so a write of any kind shows. */
function stored(db: DatabaseSync): Record<string, unknown[]> {
  const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name").all() as Array<{
    name: string;
  }>;
  return Object.fromEntries(tables.map(({ name }) => [name, db.prepare(`SELECT * FROM "${name}"`).all()]));
}

function pairWith(existing: Existing) {
  const f = fixture();
  const project = f.project("links");
  const a = f.finalize(project, "a", { completedAt: at(1), files: ["src/a.ts"] });
  const b = f.finalize(project, "b", { completedAt: at(2), files: ["src/b.ts"] });
  if (existing === "related")
    f.store.linkSessions({ sessionId: a, relatedSessionId: b, relation: "related", linked: true }, "web");
  if (existing === "a continues b")
    f.store.linkSessions({ sessionId: a, relatedSessionId: b, relation: "continues", linked: true }, "web");
  if (existing === "b continues a")
    f.store.linkSessions({ sessionId: b, relatedSessionId: a, relation: "continues", linked: true }, "web");
  const live = (): string[] =>
    (
      f.db.prepare("SELECT session_id, relation FROM session_links WHERE removed_at IS NULL").all() as Array<{
        session_id: string;
        relation: Relation;
      }>
    ).map(({ session_id, relation }) => {
      if (relation === "related") return "related";
      return session_id === a ? "a continues b" : "b continues a";
    });
  return { f, a, b, live };
}

/** What `sessionId` sees of the pair's link. */
function seenFrom(link: Exclude<Existing, "none">, own: "a" | "b") {
  if (link === "related") return "related";
  return link.startsWith(own) ? "continues" : "continued_by";
}

describe("linking a pair without saying the relation", () => {
  it.each(CELLS)("existing $existing, link($call): keeps the link there is, else related", ({ existing, call }) => {
    const { f, a, b, live } = pairWith(existing);
    const [from, to] = call === "a, b" ? [a, b] : [b, a];
    const before = stored(f.db);

    const result = send(f.store, from, to);

    const expected = existing === "none" ? "related" : existing;
    expect(live()).toEqual([expected]);
    expect(result.duplicate).toBe(existing !== "none");
    if (existing !== "none") expect(stored(f.db)).toEqual(before);
    expect(result.relation).toBe(seenFrom(expected, call === "a, b" ? "a" : "b"));
  });

  it("makes a removed link related, whatever it was", () => {
    const { f, a, b, live } = pairWith("a continues b");
    f.store.linkSessions({ sessionId: a, relatedSessionId: b, linked: false });

    expect(send(f.store, a, b)).toMatchObject({ duplicate: false, relation: "related" });
    expect(live()).toEqual(["related"]);
  });

  it("keeps both links of a pair that has two, and names the one sessionId made", () => {
    const { f, a, b, live } = pairWith("a continues b");
    f.db
      .prepare(
        `INSERT INTO session_links (id, session_id, related_session_id, relation, source, created_at)
         VALUES ('other-way', ?, ?, 'related', 'agent', ?)`,
      )
      .run(b, a, at(3));
    const before = stored(f.db);

    expect(send(f.store, a, b)).toMatchObject({ duplicate: true, relation: "continues" });
    expect(send(f.store, b, a)).toMatchObject({ duplicate: true, relation: "related" });
    expect(live()).toHaveLength(2);
    expect(stored(f.db)).toEqual(before);
  });

  it("removes the link whichever way it is asked, and then names none", () => {
    const { f, a, b, live } = pairWith("a continues b");
    const removed = f.store.linkSessions({ sessionId: b, relatedSessionId: a, linked: false });
    expect(removed).toMatchObject({ outcome: "session_link_updated", duplicate: false });
    expect(removed).not.toHaveProperty("relation");
    expect(live()).toEqual([]);
  });
});

describe("linking a pair with a relation", () => {
  const relations: readonly Relation[] = ["continues", "related"];
  const cells = CELLS.flatMap((cell) => relations.map((relation) => ({ ...cell, relation })));

  it.each(cells)("existing $existing, link($call, $relation): stores what is sent", ({ existing, call, relation }) => {
    const { f, a, b, live } = pairWith(existing);
    const [from, to] = call === "a, b" ? [a, b] : [b, a];
    const own = call === "a, b" ? "a" : "b";
    const asked = relation === "related" ? "related" : call === "a, b" ? "a continues b" : "b continues a";
    const before = stored(f.db);

    const result = send(f.store, from, to, relation);

    // `pairWith` stores a plain link from a to b, so the same link asked from b is another row.
    const same = asked === existing && (relation === "continues" || own === "a");
    expect(live()).toEqual([asked]);
    expect(result.duplicate).toBe(same);
    if (same) expect(stored(f.db)).toEqual(before);
    else expect(stored(f.db)).not.toEqual(before);
  });
});
