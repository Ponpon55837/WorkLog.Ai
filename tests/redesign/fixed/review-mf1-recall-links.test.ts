// Reproduction of the external re-review of f4131f51 (MF1), item 3: a recall hit carried its Session's links, so the
// response grew with the degree of a hit. Branch-only: recall `related` as a Page exists only on the branch.
import { describe, expect, it } from "vitest";
import { buildProjectionsIfAny } from "../../helpers/projections-if-any.js";
import { at, copyRows, fixture } from "../../helpers/repro-fixture.js";

function recallHitSize(links: number): number {
  const f = fixture();
  const project = f.project("recall");
  const hit = f.finalize(project, "zeppelin harbour migration", { completedAt: at(1), files: ["src/harbour.ts"] });
  const template = f.db.prepare("SELECT * FROM sessions WHERE id = ?").get(hit) as Record<string, unknown>;
  const addSession = copyRows(f.db, "sessions", template);
  const link = f.db.prepare(
    `INSERT INTO session_links (id, session_id, related_session_id, relation, source, created_at)
     VALUES (?, ?, ?, 'related', 'web', ?)`,
  );
  f.db.exec("BEGIN");
  for (let index = 0; index < links; index += 1) {
    const id = `neighbour-${String(index).padStart(4, "0")}`;
    addSession({ id, idempotency_key: id, title: `Neighbour ${index}`, summary: "Unrelated neighbour." });
    link.run(`link-${index}`, hit, id, new Date(Date.UTC(2026, 0, 1) + index * 1000).toISOString());
  }
  f.db.exec("COMMIT");
  buildProjectionsIfAny(f.store);
  const result = f.store.recall({ projectRoot: project.root, q: "zeppelin harbour", limit: 5 }) as unknown as {
    hits: Array<{ id: string }>;
  };
  const found = result.hits.find((item) => item.id === hit) as { id: string; score?: number } | undefined;
  expect(found).toBeDefined();
  // The score is rounded to 3 decimals and moves with the corpus and with today's date (the recency weight), so its digit
  // count is not the hit's growth: it is left out of the size (it made this test fail on 2026-12-04, 14.87 vs 10.602).
  expect(typeof found?.score).toBe("number");
  return JSON.stringify({ ...found, score: 0 }).length;
}

describe("review MF1: recall and links", () => {
  it("review MF1: a recall hit does not grow with its Session's links", () => {
    // 10 and 50 have the same number of digits, so a link count alone would not change the size.
    expect(recallHitSize(50)).toBe(recallHitSize(10));
  });
});
