// Gate B rows B8 and B9 (review-r6.md, R3): the timeline pages live. A link row's two Sessions are Sessions of the
// stream when the page is read and both sort before the row; a reader that pages while data changes may not hold the
// newer end, which entered the stream after the reader passed its position (added, restored, or its completion time
// corrected). A link whose end the reader does not hold means the reader's copy is out of date; a new walk holds it.
import { describe, expect, it } from "vitest";
import type { Completeness, TimelineLink, TimelineResult } from "../../packages/core/src/index.js";
import { copyRows, fixture } from "../helpers/repro-fixture.js";

type Timeline = Extract<TimelineResult, { outcome: "timeline" }>;

const RANGE = { from: "2031-03-01", to: "2031-03-31", timeZone: "UTC", limit: 1 } as const;
const minute = (index: number) => new Date(Date.UTC(2031, 2, 2) + index * 60_000).toISOString();
const key = (link: TimelineLink) => `${link.sessionId}>${link.relatedSessionId}`;

function nextOf(completeness: Completeness): string | undefined {
  return completeness.state === "partial" && "nextCursor" in completeness ? completeness.nextCursor : undefined;
}

/** A (oldest), B and M (newest) a minute apart, and N as `prepare` leaves it before the walk. */
function stream(prepare: "absent" | "voided" | "before range") {
  const f = fixture();
  const project = f.project("main");
  const template = f.db
    .prepare("SELECT * FROM sessions WHERE id = ?")
    .get(f.finalize(project, "template", { completedAt: "2030-01-01T00:00:00.000Z", files: [] })) as Record<
    string,
    unknown
  >;
  const add = copyRows(f.db, "sessions", template);
  for (const [id, index] of [
    ["a", 0],
    ["b", 1],
    ["m", 2],
  ] as const)
    add({ id, idempotency_key: id, completed_at: minute(index), started_at: null });
  if (prepare === "voided")
    add({ id: "n", idempotency_key: "n", completed_at: minute(5), started_at: null, voided_at: minute(6) });
  if (prepare === "before range")
    add({ id: "n", idempotency_key: "n", completed_at: "2031-02-01T00:00:00.000Z", started_at: null });
  const link = () =>
    f.db
      .prepare(
        `INSERT INTO session_links (id, session_id, related_session_id, relation, source, created_at)
         VALUES ('l-na', 'n', 'a', 'related', 'web', '2031-03-01T00:00:00.000Z')`,
      )
      .run();
  if (prepare !== "absent") link();
  const enter = () => {
    if (prepare === "absent") {
      add({ id: "n", idempotency_key: "n", completed_at: minute(5), started_at: null });
      link();
    }
    if (prepare === "voided") f.db.prepare("UPDATE sessions SET voided_at = NULL WHERE id = 'n'").run();
    if (prepare === "before range") f.db.prepare("UPDATE sessions SET completed_at = ? WHERE id = 'n'").run(minute(5));
  };
  const read = (cursor?: string) => {
    const page = f.store.getTimeline({ ...RANGE, projectId: project.id, cursor });
    if (page.outcome !== "timeline") throw new Error(`Expected a timeline: ${page.outcome}`);
    return page;
  };
  const walk = () => {
    const pages: Timeline[] = [read()];
    for (let cursor = nextOf(pages[0]!.completeness); cursor; cursor = nextOf(pages.at(-1)!.completeness))
      pages.push(read(cursor));
    return pages;
  };
  return { f, enter, read, walk };
}

describe.each([
  ["B8", "added", "absent"],
  ["B9", "restored", "voided"],
  ["B9", "with its completion time corrected", "before range"],
] as const)("%s: a Session %s during a walk at limit 1", (_row, _what, prepare) => {
  it("the walk continues to the end; the link's newer end is not held, and a new walk holds it", () => {
    const { enter, read, walk } = stream(prepare);
    const first = read();
    expect(first.sessions.map((session) => session.id)).toEqual(["m"]);
    enter();
    const pages = [first];
    for (let cursor = nextOf(first.completeness); cursor; cursor = nextOf(pages.at(-1)!.completeness)) {
      pages.push(read(cursor));
      expect(pages.length, "the walk ends").toBeLessThan(20);
    }
    const held = pages.flatMap((page) => page.sessions.map((session) => session.id));
    const links = pages.flatMap((page) => page.links.map(key));
    expect(held).toEqual(["m", "b", "a"]);
    expect(links).toEqual(["n>a"]);
    // The documented contract: the row comes after its held end; its other end is not held, so this copy is out of
    // date, and a walk started now holds both ends.
    const aPage = pages.findIndex((page) => page.sessions.some((session) => session.id === "a"));
    expect(pages.findIndex((page) => page.links.length > 0)).toBeGreaterThanOrEqual(aPage);
    expect(held).not.toContain("n");
    const fresh = walk();
    expect(fresh.flatMap((page) => page.sessions.map((session) => session.id))).toEqual(["n", "m", "b", "a"]);
    expect(fresh.flatMap((page) => page.links.map(key))).toEqual(["n>a"]);
  });
});
