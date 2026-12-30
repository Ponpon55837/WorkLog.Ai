// #659: a question about a drawing that is left open outlives the computer, takes its answer once, and stays answered.
import { afterAll, describe, expect, it } from "vitest";
import { choicesOf, previewWithDifferences } from "../../helpers/import-choices.js";
import { importAnswered } from "./chosen.js";
import { later } from "./seven.js";
import { cleanup, DIAGRAM, fileOf, finalize, first, openPc, row, twin, type Pc } from "./world.js";

afterAll(cleanup);

const AT = "2026-03-01T00:00:00.000Z";
const drawn = (title: string) => ({
  title: "One",
  verification: { status: "in_progress" },
  startedAt: AT,
  completedAt: AT,
  diagrams: [{ kind: "architecture", formatVersion: 1, title, source: DIAGRAM(title) }],
});
const shown = (pc: Pc) =>
  pc.db
    .prepare("SELECT title FROM session_diagrams WHERE voided_at IS NULL ORDER BY title")
    .all()
    .map(({ title }) => String(title));
const session = (pc: Pc) => row(pc, "sessions", "title <> 'Other'");

describe.each([false, true])("a drawing one computer took out and the other drew again, streamed %s", (streamed) => {
  it("stays asked over a restart, refuses an old choice, and once taken out never comes back", () => {
    const a = first("A", drawn("one"));
    let b = twin(a, "B");
    a.store.setDiagramVoid({ diagramId: String(row(a, "session_diagrams").id), voided: true, reason: "R" });
    later();
    finalize(b, { ...drawn("two"), idempotencyKey: String(session(b).idempotency_key) });
    later();
    const file = fileOf(a);
    const asked = () => importAnswered(b, file, "newer-wins", () => "undecided", streamed);

    // Left open: nothing is written, before and after a restart.
    const before = shown(b);
    const open = asked().rows.map(({ table }) => table);
    expect(open.length).toBeGreaterThan(0);
    expect(shown(b)).toEqual(before);
    b.store.close();
    b = openPc(b.name, b.path, b.projectId);
    expect(asked().rows.map(({ table }) => table)).toEqual(open);

    // A choice made on a preview that the computer has changed since is refused, and writes nothing.
    const old = previewWithDifferences(b.store, { bundle: file, strategy: "newer-wins" });
    const picks = old.rows.map(({ table, id }) => ({ table, id, side: "file" as const }));
    b.store.updateSessionTitle({ sessionId: String(session(b).id), title: "Since" });
    later();
    const held = JSON.stringify(fileOf(b).tables);
    expect(() =>
      b.store.importProjectData({
        bundle: file,
        strategy: "newer-wins",
        expectedPlanDigest: old.preview.planDigest,
        choices: choicesOf(old.preview, "undecided", picks)!,
      }),
    ).toThrow(expect.objectContaining({ code: "import_plan_changed" }));
    expect(JSON.stringify(fileOf(b).tables)).toBe(held);

    // The person takes it out; the same file then asks nothing and brings nothing back, after a restart too.
    importAnswered(b, file, "newer-wins", () => "file", streamed);
    later();
    expect(shown(b)).toEqual([]);
    for (const restart of [false, true]) {
      if (restart) {
        b.store.close();
        b = openPc(b.name, b.path, b.projectId);
      }
      expect(asked().rows).toEqual([]);
      expect(shown(b)).toEqual([]);
    }
  });
});
