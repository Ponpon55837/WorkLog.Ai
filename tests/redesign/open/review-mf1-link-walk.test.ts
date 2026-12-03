// Reproductions of the external re-review of f4131f51 (MF1), items 1 and 2: the walk over one Session's links.
// The Session links Page exists only on the branch, so these entries are branch-only (no base run).
import { describe, expect, it } from "vitest";
import { at, copyRows, fixture } from "../../helpers/repro-fixture.js";

type LinkPage = { items?: Array<{ id?: string; sessionId: string }>; completeness?: { nextCursor?: string } };

function sessionsWithLinks(count: number) {
  const f = fixture();
  const project = f.project("links");
  const hub = f.finalize(project, "hub", { completedAt: at(1), files: [] });
  const template = f.db.prepare("SELECT * FROM sessions WHERE id = ?").get(hub) as Record<string, unknown>;
  const addSession = copyRows(f.db, "sessions", template);
  const others: string[] = [];
  f.db.exec("BEGIN");
  for (let index = 0; index < count; index += 1) {
    const id = `other-${String(index).padStart(5, "0")}`;
    addSession({ id, idempotency_key: id });
    others.push(id);
  }
  f.db.exec("COMMIT");
  const link = f.db.prepare(
    `INSERT INTO session_links (id, session_id, related_session_id, relation, source, created_at)
     VALUES (?, ?, ?, 'related', 'web', ?)`,
  );
  return { f, project, hub, others, link };
}

/** Every link of the hub, one page of `limit` at a time. */
function walk(f: ReturnType<typeof fixture>, sessionId: string, limit = 1): string[] {
  const seen: string[] = [];
  let cursor: string | undefined;
  for (let pages = 0; pages < 50; pages += 1) {
    const page = f.store.listSessionLinks({ sessionId, limit, ...(cursor ? { cursor } : {}) }) as unknown as LinkPage;
    seen.push(...(page.items ?? []).map((item) => item.sessionId));
    cursor = page.completeness?.nextCursor;
    if (!cursor) break;
  }
  return seen;
}

describe("review MF1: the Session-link walk", () => {
  it("review MF1: a link whose created_at an import rewrites between pages is not listed twice", () => {
    const { f, hub, others, link } = sessionsWithLinks(2);
    link.run("link-a", hub, others[0], "2026-01-01T00:00:00.000Z");
    link.run("link-b", hub, others[1], "2026-01-02T00:00:00.000Z");
    const first = f.store.listSessionLinks({ sessionId: hub, limit: 1 }) as unknown as LinkPage;
    // A newer-wins import writes every column of the newer row, created_at included (project-data-transfer).
    f.db.prepare("UPDATE session_links SET created_at = '2026-01-03T00:00:00.000Z' WHERE id = 'link-a'").run();
    const rest = [];
    let cursor = first.completeness?.nextCursor;
    while (cursor) {
      const page = f.store.listSessionLinks({ sessionId: hub, limit: 1, cursor }) as unknown as LinkPage;
      rest.push(...(page.items ?? []).map((item) => item.sessionId));
      cursor = page.completeness?.nextCursor;
    }
    const all = [...(first.items ?? []).map((item) => item.sessionId), ...rest];
    expect(all).toEqual([...new Set(all)]);
  });

  it("review MF1: equal-time links in both directions with Unicode ids are all listed", () => {
    const { f, hub, others, link } = sessionsWithLinks(2);
    const time = "2026-01-01T00:00:00.000Z";
    // UTF-16 order (JavaScript) and UTF-8 byte order (SQLite BINARY) disagree between these two ids.
    link.run("link-\u{1F600}", hub, others[0], time);
    link.run("link-～", others[1], hub, time);
    expect(walk(f, hub).sort()).toEqual([...others].sort());
  });

  it("review MF1: a legal long Chinese link id makes a cursor", () => {
    const { f, hub, others, link } = sessionsWithLinks(2);
    link.run(`連結${"甲".repeat(118)}`, hub, others[0], "2026-01-01T00:00:00.000Z");
    link.run(`連結${"乙".repeat(118)}`, hub, others[1], "2026-01-02T00:00:00.000Z");
    expect(() => walk(f, hub)).not.toThrow();
  });

  it("review MF1: a one-link page checks a bounded number of candidates", () => {
    const candidatesChecked = (filtered: number): number => {
      const { f, project, hub, others, link } = sessionsWithLinks(filtered + 1);
      const paused = f.project("paused");
      f.db
        .prepare("UPDATE sessions SET project_id = ? WHERE id <> ? AND id <> ?")
        .run(paused.id, hub, others[filtered]);
      f.db.prepare("UPDATE projects SET status = 'paused' WHERE id = ?").run(paused.id);
      for (let index = 0; index < filtered; index += 1)
        link.run(`link-${index}`, hub, others[index], new Date(Date.UTC(2026, 0, 1) + index * 1000).toISOString());
      link.run("link-valid", hub, others[filtered], "2027-01-01T00:00:00.000Z");
      expect(project.id).toBeTruthy();
      // node:sqlite has no statement counters: the project rows the read looks at are counted through a view.
      let checked = 0;
      f.db.function("checked", () => {
        checked += 1;
        return 1;
      });
      f.db.exec("ALTER TABLE projects RENAME TO projects_counted");
      f.db.exec("CREATE TEMP VIEW projects AS SELECT * FROM main.projects_counted WHERE checked()");
      f.store.listSessionLinks({ sessionId: hub, limit: 1 });
      return checked;
    };
    const small = candidatesChecked(10);
    const large = candidatesChecked(3_000);
    expect(large).toBeLessThanOrEqual(2 * small);
  });
});
