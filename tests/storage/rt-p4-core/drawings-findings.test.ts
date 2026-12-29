// What the red team found in the drawings of a finalize, each as its shortest history. All hold now but
// the one with `it.fails`.
import { afterAll, describe, expect, it } from "vitest";
import { undoMigrationsAfter } from "../../helpers/schema-migration-fixture.js";
import {
  blank,
  bring,
  cleanup,
  conflicts,
  DIAGRAM,
  fileOf,
  finalize,
  first,
  openPc,
  row,
  twin,
  type Pc,
} from "./world.js";

const AT = "2026-03-01T00:00:00.000Z";
const drawn = (...titles: string[]) => ({
  title: "One",
  verification: { status: "in_progress" },
  startedAt: AT,
  completedAt: AT,
  diagrams: titles.map((title) => ({ kind: "architecture", formatVersion: 1, title, source: DIAGRAM(title) })),
});
const draw = (pc: Pc, ...titles: string[]) =>
  finalize(pc, {
    ...drawn(...titles),
    idempotencyKey: String(row(pc, "sessions", "title <> 'Other'").idempotency_key),
  });
const rename = (pc: Pc, title: string) =>
  pc.store.updateSessionTitle({ sessionId: String(row(pc, "sessions", "title <> 'Other'").id), title });
const setVoid = (pc: Pc, voided: boolean) =>
  pc.store.setDiagramVoid({ diagramId: String(row(pc, "session_diagrams").id), voided, reason: "R" });
const shown = (pc: Pc) =>
  pc.db
    .prepare("SELECT title, voided_at FROM session_diagrams ORDER BY created_at, idempotency_key")
    .all()
    .map(({ title, voided_at }) => (voided_at ? `${title} (void)` : title));
const send = (from: Pc, to: Pc) => conflicts(bring(to, fileOf(from)));
function pair(...titles: string[]): [Pc, Pc] {
  const a = first("A", drawn(...titles));
  return [a, twin(a, "B")];
}
afterAll(cleanup);
/** The database as 1.7 left it, opened again. */
const upgraded = (pc: Pc): Pc => {
  undoMigrationsAfter(pc.db, 94);
  pc.store.close();
  return openPc(pc.name, pc.path, pc.projectId);
};

describe("a drawing that was asked about is still asked about", () => {
  it("after the other computer only wrote another title", () => {
    const [a, b] = pair("one");
    draw(a, "two");
    setVoid(b, true);
    expect(send(a, b)).toHaveLength(1);
    rename(b, "By B");
    const second = send(b, a);
    expect([shown(a), second]).not.toEqual([["one (void)"], []]);
  });
  it("after the other computer drew it again", () => {
    const [a, b] = pair("one");
    setVoid(a, true);
    draw(b, "two");
    expect(send(b, a)).toHaveLength(1);
    draw(a, "three");
    const second = send(a, b);
    expect([shown(b), second]).not.toEqual([["three"], []]);
  });
});

describe("a void or a restore made knowing the other computer's drawing is no question", () => {
  it("where both had drawn the same and exchanged it", () => {
    const [a, b] = pair("one");
    for (const pc of [a, b]) draw(pc, "two");
    expect([send(a, b), send(b, a)]).toEqual([[], []]);
    setVoid(b, true);
    expect([send(b, a), shown(a)]).toEqual([[], ["two (void)"]]);
  });
  it("where who voided it then took it out", () => {
    const [a, b] = pair("one");
    setVoid(b, true);
    send(b, a);
    draw(b);
    expect([send(b, a), shown(a)]).toEqual([[], []]);
  });
});

describe("a drawing drawn again is a new row", () => {
  const ids = (pc: Pc) => pc.db.prepare("SELECT id FROM session_diagrams").all();
  it("sent again writes nothing, and only the new row leaves in a file", () => {
    const [a, b] = pair("one");
    const old = String(row(a, "session_diagrams").id);
    draw(a, "two");
    const [now, vv] = [ids(a), row(a, "sessions", "title <> 'Other'").vv];
    expect(now).not.toEqual([{ id: old }]);
    draw(a, "two");
    expect([ids(a), row(a, "sessions", "title <> 'Other'").vv]).toEqual([now, vv]);
    expect(JSON.stringify(fileOf(a))).not.toContain(old);
    expect([send(a, b), ids(b)]).toEqual([[], now]);
    expect(bring(b, fileOf(a)).changed).toBe(false);
    expect(a.store.setDiagramVoid({ diagramId: old, voided: true, reason: "R" }).outcome).toBe("not_found");
  });
  it("no table and no trigger names a drawing by its ID", () => {
    const { db } = first("A");
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all();
    const references = tables.flatMap(({ name }) => db.prepare(`PRAGMA foreign_key_list('${String(name)}')`).all());
    expect(references.filter(({ table }) => table === "session_diagrams")).toEqual([]);
    const old = String(db.prepare("SELECT id FROM session_diagrams").get()!.id);
    const holders = tables.filter(({ name }) =>
      db
        .prepare(`SELECT * FROM "${String(name)}"`)
        .all()
        .some((held) => Object.values(held).some((value) => typeof value === "string" && value.includes(old))),
    );
    expect(holders.map(({ name }) => name)).toEqual(["session_diagrams"]);
  });
});

describe("a drawing voided before the upgrade", () => {
  it("is asked about where the other computer took it out after", () => {
    let [a, b] = pair("one");
    setVoid(a, true);
    [a, b] = [upgraded(a), upgraded(b)];
    draw(b);
    expect([send(b, a).length, shown(a)]).toEqual([1, ["one (void)"]]);
  });
});

/** No export makes such a file: a drawing is refused, for the project or the Session it names, and its Session is not. */
describe("a Session of which a drawing is refused", () => {
  it.each([
    ["the other project of the file", "project_id", (b: Pc) => b.store.addProject("Two", `${b.root}-two`).id],
    ["a project that is not in the file", "project_id", () => "none"],
    ["a Session that is not in the file", "session_id", () => "none"],
  ])("M: is not counted as seen, where it names %s", (_name, column, named) => {
    const [a, b] = pair("one");
    draw(b, "two");
    const value = named(b);
    const projects = b.db.prepare("SELECT id FROM projects").all();
    const file = b.store.exportProjectData({ projectIds: projects.map(({ id }) => String(id)) });
    for (const drawing of file.tables.session_diagrams) drawing[column] = value;
    expect(conflicts(bring(a, file)).length).toBeGreaterThan(0);
    rename(a, "By A");
    const told = send(a, b);
    expect(told.length > 0 || shown(b).join() === "two").toBe(true);
  });

  it.fails.each(["project_id", "session_id"])("M: nor where it is new here, named by %s", (column) => {
    const [b] = pair("two");
    const file = fileOf(b);
    for (const drawing of file.tables.session_diagrams) drawing[column] = "none";
    const c = blank("C");
    c.projectId = b.projectId;
    expect(conflicts(bring(c, file)).length).toBeGreaterThan(0);
    if (!row(c, "sessions", "title <> 'Other'")) return;
    rename(c, "By C");
    const told = send(c, b);
    expect(told.length > 0 || shown(b).join() === "two").toBe(true);
  });
});
