// The diagrams a Session was finalized with are part of what it says: a change of them is a change of the Session, and
// an import takes them, void or not, with the Session that wins (#659).
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import type { ProjectDataImportPreview } from "../../packages/core/src/index.js";
import { redactDatabase, WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { IMPORT_PATHS, importInputThrough, type ImportPath } from "../helpers/import-paths.js";
import { exportOf, finalizedId, firstComputer, KEY, nextComputer, type Computer } from "../helpers/two-computers.js";

const STORAGE = join(import.meta.dirname, "../../packages/storage/src");
// Built at run time, so that no complete token sits in the source.
const TOKEN = `ghp_${"D".repeat(36)}`;

const drawing = (name: string) => ({
  kind: "architecture" as const,
  formatVersion: 1 as const,
  title: name,
  source: JSON.stringify({ version: 1, nodes: [{ id: "n", label: name }], edges: [] }),
});

/** Sends the record with these drawings; the text is the same every time. A record that came in goes by its address. */
function draw(on: Drawer, ...names: string[]): string {
  const { id } = on.f.db.prepare("SELECT max(id) AS id FROM sessions WHERE id <> ?").get(on.shared)!;
  return finalizedId(
    on.f.store.finalizeSession({
      projectRoot: on.root,
      idempotencyKey: id === null || on.made ? KEY : `record:${String(id)}`,
      title: "Title",
      summary: "Summary.",
      completedAt: "2026-03-02T09:00:00.000Z",
      verification: { status: "in_progress" },
      diagrams: names.map(drawing),
    }),
  );
}

type Drawer = Computer & { made?: boolean };

interface Drawn {
  id: string;
  title: string;
  voided: number;
}
const drawnOn = (on: Computer) =>
  on.f.db
    .prepare("SELECT id, title, voided_at IS NOT NULL AS voided FROM session_diagrams ORDER BY idempotency_key")
    .all() as unknown as Drawn[];
const shown = (on: Computer) => drawnOn(on).map(({ title, voided }) => (voided ? `${title} (void)` : title));
const setVoid = (on: Computer, voided: boolean, place = 0) =>
  on.f.store.setDiagramVoid({ diagramId: drawnOn(on)[place]!.id, voided, reason: "Fictional." });
const changesOf = (on: Computer, id: string) =>
  Object.values(JSON.parse(String(on.f.db.prepare("SELECT vv FROM sessions WHERE id = ?").get(id)!.vv))).reduce<number>(
    (sum, count) => sum + Number(count),
    0,
  );

function bring(path: ImportPath, to: Computer, bundle: ReturnType<typeof exportOf>): ProjectDataImportPreview {
  const input = () => importInputThrough(path, bundle, { strategy: "newer-wins" });
  const preview = to.f.store.previewProjectDataImport(input());
  to.f.store.importProjectData(input());
  return preview;
}
const askedOf = (preview: ProjectDataImportPreview) =>
  preview.conflictGroups.map(({ table, category }) => `${table}: ${category}`);

/** Each takes the other's file, twice, and the last files change nothing. The questions of every import, in order. */
function exchange(path: ImportPath, a: Computer, b: Computer): string[][] {
  const asked = [1, 2].flatMap(() => [bring(path, a, exportOf(b)), bring(path, b, exportOf(a))].map(askedOf));
  expect(bring(path, a, exportOf(b)).writesData).toBe(false);
  expect(bring(path, b, exportOf(a)).writesData).toBe(false);
  return asked;
}

/** The fixture closes the store it made: that one is given back closed, so its second close is none. */
function reopen(on: Computer, databasePath: string): void {
  on.f.store.close = () => {};
  const store = new WorkIntelligenceStore(databasePath, { backup: { directory: `${databasePath}-kept` } });
  onTestFinished(() => store.close());
  on.f = { ...on.f, store, db: store.databaseHandle };
}

function pair(...names: string[]): [Computer, Computer, string] {
  const a = { ...firstComputer(), made: true };
  const b = nextComputer(a);
  const id = draw(a, ...names);
  bring("bundle", b, exportOf(a));
  return [a, b, id];
}

describe.each(IMPORT_PATHS)("the drawings of a record that two computers hold (%s)", (path) => {
  it("come and go with the changes of one computer, and nobody is asked", () => {
    const [a, b] = pair("one");
    for (const names of [["one", "two"], ["one, again", "two"], ["one, again"], [], ["one"]]) {
      draw(a, ...names);
      expect(askedOf(bring(path, b, exportOf(a)))).toEqual([]);
      expect(shown(b)).toEqual(names);
      expect(bring(path, b, exportOf(a)).writesData).toBe(false);
    }
  });

  it("are asked about with the Session where the other computer changed its title", () => {
    const [a, b, id] = pair("one");
    b.f.store.updateSessionTitle({ sessionId: id, title: "Title of B" });
    draw(a, "one", "two");
    expect(exchange(path, a, b)).toEqual(Array(4).fill(["sessions: both_changed"]));
    expect([shown(a), shown(b)]).toEqual([["one", "two"], ["one"]]);
  });

  it("stay out once taken out, whatever an earlier file says", () => {
    const [a, b] = pair("one");
    const earlier = exportOf(b);
    draw(a);
    expect(askedOf(bring(path, a, earlier))).toEqual([]);
    expect(shown(a)).toEqual([]);
    expect(exchange(path, a, b)).toEqual([[], [], [], []]);
    expect(shown(b)).toEqual([]);
  });

  it.each([
    ["voided", (b: Computer) => setVoid(b, true), "one (void)"],
    [
      "voided and restored",
      (b: Computer) => {
        setVoid(b, true);
        setVoid(b, false);
      },
      "one",
    ],
  ])("are listed on both where one was drawn again here and %s there", (_, act, there) => {
    const [a, b] = pair("one");
    draw(a, "one, again");
    act(b);
    expect(exchange(path, a, b)).toEqual(Array(4).fill(["sessions: both_changed"]));
    expect([shown(a), shown(b)]).toEqual([["one, again"], [there]]);
  });

  it.each([
    ["voided", true, "one (void)"],
    ["restored", false, "one"],
  ])("are listed on both where one was taken out here and %s there", (_, voided, there) => {
    const [a, b] = pair("one");
    if (!voided) {
      setVoid(a, true);
      bring(path, b, exportOf(a));
    }
    setVoid(b, voided);
    draw(a);
    expect(exchange(path, a, b)).toEqual(Array(4).fill(["sessions: both_changed"]));
    expect([shown(a), shown(b)]).toEqual([[], [there]]);
  });

  it("go without a question where who had voided one took it out", () => {
    const [a, b] = pair("one");
    setVoid(b, true);
    bring(path, a, exportOf(b));
    draw(b);
    expect(askedOf(bring(path, a, exportOf(b)))).toEqual([]);
    expect(shown(a)).toEqual([]);
  });

  it("take a void and a restore of the other computer, of one that each drew by itself too", () => {
    const [a, b] = pair("one");
    for (const on of [a, b]) draw(on, "two");
    expect(exchange(path, a, b)).toEqual([[], [], [], []]);
    for (const [voided, title] of [
      [true, "two (void)"],
      [false, "two"],
    ] as const) {
      setVoid(b, voided);
      expect(askedOf(bring(path, a, exportOf(b)))).toEqual([]);
      expect(shown(a)).toEqual([title]);
    }
  });

  it("are asked about where each computer voided one for another reason", () => {
    const [a, b] = pair("one");
    setVoid(a, true);
    b.f.store.setDiagramVoid({ diagramId: drawnOn(b)[0]!.id, voided: true, reason: "Another." });
    expect(exchange(path, a, b)).toEqual(Array(4).fill(["sessions: both_changed"]));
  });

  // The Session said it had seen the file while a drawing of it was still asked about, so the next file took that one.
  it("are asked about until somebody answers, whatever changes in between", () => {
    const [a, b, id] = pair("one");
    draw(a, "two");
    setVoid(b, true);
    bring(path, b, exportOf(a));
    b.f.store.updateSessionTitle({ sessionId: id, title: "Title of B" });
    expect(askedOf(bring(path, a, exportOf(b)))).toEqual(["sessions: both_changed"]);
    draw(a, "three");
    expect(askedOf(bring(path, b, exportOf(a)))).toEqual(["sessions: both_changed"]);
    expect([shown(a), shown(b)]).toEqual([["three"], ["one (void)"]]);
  });

  it.each([
    ["", false, "two"],
    [" and voided it", true, "two (void)"],
  ])("are no question where each computer drew the same%s by itself", (_, voided, title) => {
    const [a, b] = pair("one");
    for (const on of [a, b]) {
      draw(on, "two");
      if (voided) setVoid(on, true);
    }
    expect(drawnOn(a)[0]!.id).not.toBe(drawnOn(b)[0]!.id);
    expect(exchange(path, a, b)).toEqual([[], [], [], []]);
    expect([shown(a), shown(b)]).toEqual([[title], [title]]);
  });

  it("are no question of two changes after the database of one was masked", () => {
    const [a, b, id] = pair("one", "two");
    for (const { f } of [a, b])
      f.db.prepare("UPDATE session_diagrams SET title = ? WHERE title = 'one'").run(`Drawn with ${TOKEN}`);
    // Both hold one secret under one vector: B has what A has.
    const row = a.f.db.prepare("SELECT id, vv FROM session_diagrams WHERE title LIKE 'Drawn%'").get()!;
    b.f.db.prepare("UPDATE session_diagrams SET vv = ? WHERE id = ?").run(String(row.vv), String(row.id));
    const before = changesOf(a, id);
    const databasePath = a.f.db.location()!;
    a.f.store.close();
    expect(
      redactDatabase({ databasePath, apply: true, backup: { directory: `${databasePath}-kept` } }).redactions.total,
    ).toBe(1);
    reopen(a, databasePath);
    expect(changesOf(a, id)).toBe(before + 1);
    expect(exchange(path, a, b)).toEqual([[], [], [], []]);
    // Text that is masked by the rules alone is no difference: B keeps what it holds until it is masked there.
    expect([shown(a), shown(b)].map(([first]) => first!.includes(TOKEN))).toEqual([false, true]);
  });
});

// No export makes such a file: a drawing names another project or Session than the Session it was finalized with.
describe.each(IMPORT_PATHS)("a Session of which a drawing is refused (%s)", (path) => {
  it.each([
    ["another project of the file", "project_id", (b: Computer) => b.f.store.addProject("Two", `${b.root}-two`).id],
    ["a project the file does not have", "project_id", () => "none"],
    ["a Session the file does not have", "session_id", () => "none"],
  ])("stays as it is here and is told, and its file is not counted as seen, where it names %s", (_, column, named) => {
    const [a, b, id] = pair("one");
    draw(b, "two");
    const value = named(b);
    const projects = b.f.db.prepare("SELECT id FROM projects").all();
    const file = b.f.store.exportProjectData({ projectIds: projects.map((row) => String(row.id)) });
    for (const row of file.tables.session_diagrams!) row[column] = value;
    const version = () => a.f.db.prepare("SELECT vv FROM sessions WHERE id = ?").get(id);
    const before = version();
    expect(askedOf(bring(path, a, file))).toContain("sessions: dependency");
    expect([shown(a), version()]).toEqual([["one"], before]);
    // The whole file still comes as if the refused one had never been read.
    expect(askedOf(bring(path, a, exportOf(b)))).toEqual([]);
    expect(shown(a)).toEqual(["two"]);
  });
});

describe("a change of the drawings", () => {
  it("counts once on its Session, with the text of the same call or without", () => {
    const [a, , id] = pair("one");
    const counts = () => changesOf(a, id);
    const start = counts();
    draw(a, "one");
    expect(counts()).toBe(start);
    draw(a, "one, again", "two", "three");
    expect(counts()).toBe(start + 1);
    a.f.store.finalizeSession({
      projectRoot: a.root,
      idempotencyKey: KEY,
      title: "Title",
      summary: "Another summary.",
      verification: { status: "in_progress" },
      diagrams: [drawing("four")],
    });
    expect(counts()).toBe(start + 2);
  });

  it("counts a void and a restore, and moves no time of the content", () => {
    const [a, , id] = pair("one");
    const start = changesOf(a, id);
    const time = () => a.f.db.prepare("SELECT content_updated_at AS at FROM sessions WHERE id = ?").get(id)!.at;
    const was = time();
    setVoid(a, true);
    setVoid(a, true);
    expect([changesOf(a, id), time()]).toEqual([start + 1, was]);
    setVoid(a, false);
    expect([changesOf(a, id), time()]).toEqual([start + 2, was]);
  });

  it("is none where one is attached by itself, or that one is voided", () => {
    const [a, , id] = pair();
    const start = changesOf(a, id);
    a.f.store.attachDiagram({ sessionId: id, idempotencyKey: "later", ...drawing("attached") });
    setVoid(a, true);
    expect(changesOf(a, id)).toBe(start);
  });

  it("is one where a diagram is attached under the key of a place of the finalize", () => {
    const [a, , id] = pair("one");
    const start = changesOf(a, id);
    a.f.store.attachDiagram({ sessionId: id, idempotencyKey: `${KEY}:diagram:1`, ...drawing("two") });
    expect([shown(a), changesOf(a, id)]).toEqual([["one", "two"], start + 1]);
  });

  it.each([
    ["one that both sides hold", ["one"], ["one", "two"]],
    ["one that only this side holds", ["one", "two"], ["one, again"]],
  ])("is refused by an import that was previewed before it, for %s", (_name, here, there) => {
    const [a, b, id] = pair("one");
    b.f.store.updateSessionTitle({ sessionId: id, title: "Title of B" });
    draw(b, ...here);
    draw(a, ...there);
    const request = { bundle: exportOf(a), strategy: "newer-wins" as const };
    const { planDigest } = b.f.store.previewProjectDataImport(request);
    b.f.db.prepare("UPDATE session_diagrams SET title = title || ', elsewhere' WHERE title = ?").run(here.at(-1)!);
    expect(() => b.f.store.importProjectData({ ...request, expectedPlanDigest: planDigest })).toThrow(
      expect.objectContaining({ code: "import_plan_changed" }),
    );
  });
});

/**
 * Whether each write that can reach `session_diagrams` may change G(s), and who counts it. A new writer has no answer
 * here and fails: decide, then count it (`holdSessionContent`, `holdDrawings`, `holdEveryDrawing`) or say why it need not.
 */
const WRITERS: Record<string, string> = {
  "diagram-service.ts: DELETE": "may: replaceWithFinalize, inside holdSessionContent of the finalize",
  "diagram-service.ts: INSERT": "may: attach holds the content itself, replaceWithFinalize as above",
  "diagram-service.ts: UPDATE": "may: setVoid, inside holdDrawings",
  "project-data-diagram-sets.ts: DELETE": "import: the Session takes the counts of the file",
  "project-deletion-service.ts: DELETE": "permanent deletion: the Session goes too",
  // Writers that build the table's name.
  "database-open.ts: DELETE": "never: WHERE 0",
  "database-redaction.ts: UPDATE": "may: redactDatabase, inside holdEveryDrawing",
  "deletion-record.ts: UPDATE": "never: references only",
  "first-versions.ts: UPDATE": "never: the counts",
  "project-data-transfer.ts: INSERT": "import: the Session takes the counts of the file",
  "project-data-transfer.ts: UPDATE": "import: as above; masked on the way in, countedHere",
  "projector/projector.ts: DELETE": "never: derived tables",
  "projector/projector.ts: INSERT": "never: derived tables",
  "projector/projector.ts: UPDATE": "never: derived tables",
  "projector/knowledge-page-state.ts: DELETE": "never: derived tables",
  "query/page-anchors.ts: DELETE": "never: a temporary table",
  "query/page-anchors.ts: INSERT": "never: a temporary table",
  "request-merge.ts: UPDATE": "never: request tables",
  "request-status-migration.ts: INSERT": "never: request tables",
  "row-versions.ts: UPDATE": "never: the counts",
  "schema-migrations.ts: UPDATE": "never: stamps, counts and walk order",
  "sqlite-fts.ts: DELETE": "never: search tables",
  "sqlite-fts.ts: INSERT": "never: search tables",
  "stalled-requests.ts: UPDATE": "never: request tables",
  "stored-times.ts: UPDATE": "never: times",
};

it("every writer of the diagrams says whether it may change what a Session was finalized with", () => {
  const found = readdirSync(STORAGE, { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".ts"))
    .flatMap((file) =>
      [
        ...readFileSync(join(STORAGE, file), "utf8").matchAll(
          /\b(INSERT|UPDATE|DELETE)(?: OR \w+)?(?: INTO| FROM)? (?:session_diagrams\b|(?:main\.)?"?\$\{[^}]+\})/g,
        ),
      ].map(([, verb]) => `${file}: ${verb}`),
    );
  expect([...new Set(found)].sort()).toEqual(Object.keys(WRITERS).sort());
});
