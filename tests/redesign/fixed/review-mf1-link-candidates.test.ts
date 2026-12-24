// Reproductions of the external re-review of f4131f51 (MF1), item 2: candidate work of one Session's links page.
// The Session links Page exists only on the branch, so these entries are branch-only (no base run).
import { describe, expect, it } from "vitest";
import { vmStepsAvailable, withReadProbe } from "../../../packages/storage/src/query/read-probe.js";
import { LINK_CANDIDATE_METER } from "../../../packages/storage/src/query/link-candidates.js";
import { at, copyRows, fixture } from "../../helpers/repro-fixture.js";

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

describe("review MF1: the Session-link walk", () => {
  // The reader checks each candidate's project in the page, so the candidates it checked are the rows its statements
  // gave; where node:sqlite counts VM steps, the steps also bound the rows a statement passed over inside SQLite.
  it("review MF1: a one-link page checks a bounded number of candidates", () => {
    const candidatesChecked = (filtered: number): { rows: number; vmSteps?: number } => {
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
      const { totals } = withReadProbe(f.db, () => f.store.listSessionLinks({ sessionId: hub, limit: 1 }));
      return { rows: totals.rows, vmSteps: totals.vmSteps };
    };
    // Both past the page's candidate limit (`LINK_CANDIDATE_METER`): four times the links, no more candidates.
    const small = candidatesChecked(3_000);
    const large = candidatesChecked(12_000);
    expect(small.rows).toBeLessThanOrEqual(LINK_CANDIDATE_METER + 10);
    expect(large.rows).toBeLessThanOrEqual(small.rows);
    if (vmStepsAvailable()) expect(large.vmSteps!).toBeLessThanOrEqual(2 * small.vmSteps!);
  });
});
