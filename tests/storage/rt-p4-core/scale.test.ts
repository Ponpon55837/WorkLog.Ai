// More rows than an import counts in one statement (VERSIONS_PER_WRITE): each is written once, whichever batch it is in.
import { afterAll, expect, it } from "vitest";
import { allVectors, blank, cleanup, fileOf, first, type Pc } from "./world.js";

afterAll(cleanup);
const ROWS = 2_500;

const written = (pc: Pc) => Number(pc.db.prepare("SELECT total_changes() AS n").get()!.n);
const evidence = (pc: Pc) => pc.db.prepare("SELECT id, void_reason, vv FROM evidence ORDER BY id").all();

it(`${ROWS} rows added and then edited are taken with their counts, and the same file again writes none of them`, () => {
  const [from, to] = [first(), blank("B")];
  to.projectId = from.projectId;
  from.db
    .prepare(
      `WITH RECURSIVE made(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM made WHERE n < ?)
       INSERT INTO evidence (id, session_id, project_id, kind, reference, summary, captured_at, state_changed_at)
       SELECT 'e' || n, (SELECT id FROM sessions WHERE title <> 'Other'), ?, 'test', 'r' || n, 'summary ' || n,
         '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z' FROM made`,
    )
    .run(ROWS, from.projectId);
  const take = () => {
    const before = written(to);
    const { changed } = to.store.importProjectData({ bundle: fileOf(from), strategy: "newer-wins" });
    return { changed, rows: written(to) - before };
  };

  for (const edit of [undefined, "2026-02-01T00:00:00.000Z"]) {
    if (edit) from.db.prepare("UPDATE evidence SET void_reason = 'x', voided_at = ?1, state_changed_at = ?1").run(edit);
    expect(take()).toMatchObject({ changed: true });
    expect(evidence(to)).toEqual(evidence(from));
    expect(allVectors(to)).toEqual(allVectors(from));
    const again = take();
    expect(again.changed).toBe(false);
    expect(again.rows).toBeLessThan(10);
  }
});
