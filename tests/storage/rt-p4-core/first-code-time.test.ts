// Red team of the rules decided in df4423d34: every first code has the time in it, and no time is compared.
// `it.fails` holds a finding: it passes while the product is wrong, and goes red when it is fixed.
import { afterAll, describe, expect, it } from "vitest";
import type { ProjectDataExport, ProjectDataRow } from "../../../packages/core/src/index.js";
import { undoMigrationsAfter } from "../../helpers/schema-migration-fixture.js";
import { walkFirstCodeTimes, type TimeRules } from "./first-code-time.js";
import { bring, cleanup, conflicts, fileOf, first, openPc, row, twin, type Pc } from "./world.js";

afterAll(cleanup);

const BEFORE: TimeRules = { code: "content", settledBy: "none", hides: false };
const DECIDED: TimeRules = { code: "content and time", settledBy: "a first code", hides: false };

describe("the decided rules in every short history", () => {
  it.each([
    [2, 7],
    [3, 5],
  ])("lose nothing and ask nothing of a file taken again (%i computers, %i steps)", (computers, steps) => {
    const [before, decided] = [BEFORE, DECIDED].map((rules) => walkFirstCodeTimes(rules, computers, steps));
    const asks = ({ imports, asked, needless }: typeof before & object) =>
      `${asked} asked, ${needless.count} needless, of ${imports}`;
    console.log(`${computers}x${steps}: before ${asks(before!)}; decided ${asks(decided!)}`);
    expect([decided!.lost, decided!.again, decided!.needlessSynced].map(({ count }) => count)).toEqual([0, 0, 0]);
    expect(before!.again.count).toBeGreaterThan(0);
    // The walk is long enough to see what 64963b115 loses.
    if (computers === 2) expect(before!.lost.count).toBeGreaterThan(0);
  });

  // Decided: a code made from words a person hid never stays, an answer brings none back, and the price is this.
  it("ask of hidden words again only by a file that still has them", () => {
    for (const [computers, steps] of [
      [2, 7],
      [3, 5],
    ] as const) {
      const { lost, again, againHidden } = walkFirstCodeTimes({ ...DECIDED, hides: true }, computers, steps);
      expect([lost.count, againHidden.count]).toEqual([0, 0]);
      expect(again.count).toBeGreaterThan(0);
      if (computers === 2) expect(again.shortest).toBe("A 升級，A 隱藏文字，B→A");
    }
  });

  it("ask once where the other computer first takes the hidden words", () => {
    const { needlessHidden, needlessBothHidden } = walkFirstCodeTimes({ ...DECIDED, hides: true }, 2, 6);
    expect(needlessHidden.shortest).toBe("A 升級，A 隱藏文字，B 升級，A→B");
    // Not of the hiding: an answer that takes the file's words counts as a change here, as every answer does.
    expect(needlessBothHidden.shortest).toBe("A 升級，A 隱藏文字，B 升級，A→B，A 修改，A→B");
  });
});

/** The file as 1.7 writes it: no row has a count. */
function uncounted(pc: Pc): ProjectDataExport {
  const file = fileOf(pc);
  for (const rows of Object.values(file.tables)) for (const each of rows as ProjectDataRow[]) delete each.vv;
  return file;
}

describe("a file whose row is masked here", () => {
  // Holds now. Goes red if a masked row only loses its first codes: then nothing says that this side has seen the file.
  it.each(["1.7", "1.8"])("is no question after the row was edited here (a file of %s)", (version) => {
    const a = first("A");
    const file = structuredClone(version === "1.7" ? uncounted(a) : fileOf(a));
    file.tables.knowledge!.find(({ title }) => title === "K 0")!.body = `Dry ghp_${"D".repeat(36)}`;
    const b = openPc("B", `${a.path}.B`, a.projectId);
    b.store.importProjectData({ bundle: file, strategy: "newer-wins" });
    b.store.updateProject(b.projectId, { status: "tracked" });
    expect(row(b, "knowledge", "title = 'K 0'").body).not.toContain("ghp_");
    b.db.prepare("UPDATE knowledge SET title = 'Edited' WHERE title = 'K 0'").run();
    expect(conflicts(bring(b, file))).toEqual([]);
  });
});

describe("a row the upgrade itself changes", () => {
  it.fails("M: superseded Knowledge that 1.7 left active is one row in the file and after the upgrade", () => {
    const a = first("A");
    const old = String(row(a, "knowledge").id);
    a.store.recordKnowledge({
      projectRoot: a.root,
      idempotencyKey: "k2",
      kind: "gotcha",
      title: "K 1",
      body: "Wet.",
      supersedesId: old,
    } as never);
    const b = twin(a, "B");
    const leftActive = (pc: Pc) => pc.db.prepare("UPDATE knowledge SET status = 'active' WHERE id = ?").run(old);
    leftActive(a);
    const file = uncounted(a);
    undoMigrationsAfter(b.db, 74);
    leftActive(b);
    b.store.close();
    const upgraded = openPc("B", b.path, b.projectId);
    expect(row(upgraded, "knowledge", `id = '${old}'`).status).toBe("archived");
    expect(conflicts(bring(upgraded, file))).toEqual([]);
  });
});
