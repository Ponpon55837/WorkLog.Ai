// Reproduction of review finding F2: path search returned a longer path as complete while a shorter one exists, because
// the link read took its LIMIT before dropping links to retired Sessions.
import { describe, expect, it } from "vitest";
import { at, copyRows, fixture } from "../../helpers/repro-fixture.js";

describe("review F2: path search", () => {
  it("review F2: finds the 2-step path behind 600 links to voided Sessions", () => {
    const f = fixture();
    const p1 = f.project("p1");
    const p2 = f.project("p2");
    const p3 = f.project("p3");
    const start = f.finalize(p1, "S", { completedAt: at(1), files: ["src/shared.ts"] });
    const sibling = f.finalize(p1, "A", { completedAt: at(2), files: ["src/shared.ts"] });
    const target = f.finalize(p2, "T", { completedAt: at(3), files: [] });
    const middle = f.finalize(p3, "M", { completedAt: at(4), files: [] });
    const template = f.db.prepare("SELECT * FROM sessions WHERE id = ?").get(start) as Record<string, unknown>;
    const addSession = copyRows(f.db, "sessions", template);
    const link = f.db.prepare(
      `INSERT INTO session_links (id, session_id, related_session_id, relation, source, created_at)
       VALUES (?, ?, ?, 'related', 'web', ?)`,
    );
    const linkAt = (from: string, to: string, n: number) =>
      link.run(`link-${n}`, from, to, new Date(Date.UTC(2026, 0, 1) + n * 1000).toISOString());
    f.db.exec("BEGIN");
    for (let index = 0; index < 600; index += 1) {
      const id = `dead-${String(index).padStart(4, "0")}`;
      addSession({ id, idempotency_key: id, voided_at: at(9), changed_files_json: "[]" });
      linkAt(start, id, index);
    }
    linkAt(middle, start, 1000);
    linkAt(middle, target, 1001);
    linkAt(sibling, target, 1002);
    f.db.exec("COMMIT");
    const result = f.store.getGraphPath({ from: `session:${start}`, to: `session:${target}` }) as unknown as {
      found: boolean;
      steps: unknown[];
    };
    expect(result.found).toBe(true);
    expect(result.steps).toHaveLength(2);
  });
});
