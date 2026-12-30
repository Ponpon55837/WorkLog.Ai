import { readdirSync, statSync, statfsSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterAll, describe, it } from "vitest";
import { undoMigrationsAfter } from "../../helpers/schema-migration-fixture.js";
import { blank, cleanup, fileOf, first, openPc, type Pc } from "./world.js";
afterAll(cleanup);
const N = Number(process.env.RT_ROWS ?? 2_000);
const log = (name: string, value: unknown) => console.log(`## ${name} ${JSON.stringify(value)}`);
const size = (pc: Pc) =>
  Object.fromEntries(
    readdirSync(dirname(pc.path))
      .filter((f) => f.startsWith(basename(pc.path)))
      .filter((f) => statSync(join(dirname(pc.path), f)).isFile())
      .map((f) => [f.replace(basename(pc.path), "db"), Math.round(statSync(join(dirname(pc.path), f)).size / 1e6)]),
  );
const measure = <T>(pc: Pc, name: string, run: () => T): T => {
  const changes = () => Number((pc.db.prepare("SELECT total_changes() AS n").get() as { n: number }).n);
  const [at, was] = [performance.now(), changes()];
  const out = run();
  log(name, {
    ms: Math.round(performance.now() - at),
    rowsWritten: changes() - was,
    perRow: Number(((changes() - was) / N).toFixed(2)),
    mb: size(pc),
  });
  return out;
};
describe("scale", () => {
  it(`${N} rows`, () => {
    const a = first();
    const s = String((a.db.prepare("SELECT id FROM sessions WHERE title <> 'Other'").get() as { id: string }).id);
    a.db.exec("BEGIN");
    const add = a.db.prepare(
      "INSERT INTO evidence (id, session_id, project_id, kind, reference, summary, captured_at, state_changed_at) VALUES (?, ?, ?, 'test', ?, ?, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')",
    );
    measure(a, "insert", () => {
      for (let i = 0; i < N; i += 1) add.run(`e${i}`, s, a.projectId, `r${i}`, `summary ${i} ${"x".repeat(60)}`);
    });
    a.db.exec("COMMIT");
    const b = blank("B");
    b.projectId = a.projectId;
    const f0 = fileOf(a);
    const go = (name: string, f = f0) =>
      measure(b, name, () => {
        const r = b.store.importProjectData({ bundle: f, strategy: "newer-wins" });
        return r.changed;
      });
    log("changed", go("import: add all"));
    log("changed", go("import: the same file again"));
    measure(a, "edit all", () =>
      a.db
        .prepare(
          "UPDATE evidence SET void_reason = 'x', voided_at = '2026-02-01T00:00:00.000Z', state_changed_at = '2026-02-01T00:00:00.000Z'",
        )
        .run(),
    );
    log("changed", go("import: replace all", fileOf(a)));
    log("changed", go("import: that file again", fileOf(a)));
    if ("vv" in (b.db.prepare("SELECT * FROM evidence LIMIT 1").get() as object)) {
      b.db.exec("BEGIN");
      log(
        "plan",
        b.db
          .prepare(
            "EXPLAIN QUERY PLAN UPDATE evidence SET vv = said.value ->> 1 FROM json_each(?) said WHERE evidence.id = said.value ->> 0",
          )
          .all("[]")
          .map((r) => (r as { detail: string }).detail),
      );
      b.db.exec("ROLLBACK");
      measure(b, "undo the two migrations", () => undoMigrationsAfter(b.db, 94));
      b.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
      b.store.close();
      const free = () => {
        const t = statfsSync(tmpdir());
        return Math.round((t.bfree * t.bsize) / 1e6);
      };
      const [at, was] = [performance.now(), free()];
      const c = openPc("B", b.path, b.projectId);
      log("upgrade 94 → latest", { ms: Math.round(performance.now() - at), diskUsedMb: was - free(), mb: size(c) });
      const [again] = [performance.now()];
      c.store.close();
      openPc("B", b.path, b.projectId).store.close();
      log("open again", Math.round(performance.now() - again));
    }
  }, 900_000);
});
