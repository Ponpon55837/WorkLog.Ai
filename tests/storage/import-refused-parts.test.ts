// A Session is taken from a file with every drawing, decision and item the file has for it, or not at all: its counts
// would otherwise say that this computer has seen what was refused, and its next file would take it from the other (#659).
import { describe, expect, it } from "vitest";
import type { ProjectDataImportStrategy } from "../../packages/core/src/index.js";
import { importAsking } from "../helpers/import-choices.js";
import { IMPORT_PATHS, importInputThrough, type ImportPath } from "../helpers/import-paths.js";
import { exportOf, finalizedId, firstComputer, KEY, nextComputer, type Computer } from "../helpers/two-computers.js";

/** Sends the record with this many drawings, decisions and next steps. */
function send(on: Computer, count: number, idempotencyKey = KEY): string {
  const names = ["one", "two"].slice(0, count);
  return finalizedId(
    on.f.store.finalizeSession({
      projectRoot: on.root,
      idempotencyKey,
      title: "Title",
      summary: "Summary.",
      completedAt: "2026-03-02T09:00:00.000Z",
      verification: { status: "in_progress" },
      workSummary: {
        outcomes: [],
        scope: [],
        decisions: names.map((text) => ({ text, origin: "agent_autonomous" })),
        verification: [],
        nextSteps: names,
      },
      diagrams: names.map((title) => ({
        kind: "architecture",
        formatVersion: 1,
        title,
        source: JSON.stringify({ version: 1, nodes: [{ id: "n", label: title }], edges: [] }),
      })),
    }),
  );
}

const PARTS = {
  session_diagrams: ["title", "session_id", "voided_at IS NULL"],
  session_decisions: ["text", "session_id", "retired_at IS NULL"],
  outstanding_items: ["text", "source_session_id", "status, retired_at IS NULL"],
} as const;
type Part = keyof typeof PARTS;
const partsOf = (on: Computer, sessionId: string) =>
  Object.entries(PARTS).map(([table, [name, owner, state]]) =>
    on.f.db.prepare(`SELECT ${name}, ${state} FROM ${table} WHERE ${owner} = ? ORDER BY 1, 2`).all(sessionId),
  );
const versionOf = (on: Computer, id: string) => on.f.db.prepare("SELECT vv FROM sessions WHERE id = ?").get(id)?.vv;

function bring(
  path: ImportPath,
  to: Computer,
  bundle: ReturnType<typeof exportOf>,
  strategy?: ProjectDataImportStrategy,
) {
  return importAsking(
    to.f.store,
    importInputThrough(path, bundle, { strategy: strategy ?? "newer-wins" }),
  ).conflictGroups.map(({ table, category }) => `${table}: ${category}`);
}

/** B has a second of each part, its second item done. A has the record with one of each, or does not have it yet. */
function computers(isNew: boolean) {
  const b = firstComputer();
  const early = isNew ? nextComputer(b) : undefined;
  const id = send(b, 1);
  const a = early ?? nextComputer(b);
  send(b, 2);
  const { id: itemId } = b.f.db.prepare("SELECT id FROM outstanding_items WHERE text = 'two'").get()!;
  b.f.store.updateOutstandingItemStatus(String(itemId), "completed", "web");
  return { a, b, id };
}

const REFUSED = Object.keys(PARTS).flatMap((table) => [
  [table as Part, "a project the file does not have"] as const,
  [table as Part, "another project of the file"] as const,
  // A decision that names no Session of the file is not one that its Session is known to lack.
  ...(table === "session_decisions" ? [] : [[table as Part, "a Session the file does not have"] as const]),
]);

describe.each(IMPORT_PATHS)("a Session of which a part is refused (%s)", (path) => {
  it.each(REFUSED.flatMap((row) => [[...row, "held here", false] as const, [...row, "new here", true] as const]))(
    "stays out with its counts where one of its %s names %s, %s",
    (table, names, _state, isNew) => {
      const { a, b, id } = computers(isNew);
      const [name, owner] = PARTS[table];
      const other = b.f.store.addProject("Two", `${b.root}-two`).id;
      const file = b.f.store.exportProjectData({ projectIds: [b.id, other] });
      for (const row of file.tables[table]!.filter((part) => part[name] === "two")) {
        if (names.startsWith("a Session")) row[owner] = "none";
        else row.project_id = names.startsWith("another") ? other : "none";
      }
      const before = [versionOf(a, id), partsOf(a, id)];

      expect(bring(path, a, file, isNew ? "merge" : "newer-wins")).toContain("sessions: dependency");

      expect([versionOf(a, id), partsOf(a, id)]).toEqual(before);
      // The whole file still comes as if the refused one had never been read.
      expect(bring(path, a, exportOf(b))).toEqual([]);
      expect(partsOf(a, id)).toEqual(partsOf(b, id));
    },
  );

  it("stays out also where this computer has the refused item", () => {
    const { a, b, id } = computers(false);
    const file = exportOf(b);
    for (const row of file.tables.outstanding_items!) if (row.text === "one") row.project_id = "none";
    const before = [versionOf(a, id), partsOf(a, id)];
    expect(bring(path, a, file)).toContain("sessions: dependency");
    expect([versionOf(a, id), partsOf(a, id)]).toEqual(before);
  });

  it("is not taken for one that was deleted here, though both were made under one key with the same words", () => {
    const b = firstComputer();
    const a = nextComputer(b);
    const gone = send(a, 1);
    const id = send(b, 1);
    bring(path, b, exportOf(a));
    bring(path, a, exportOf(b));
    a.f.store.setSessionVoid({ sessionId: gone, voided: true, reason: "Fictional." });
    expect(a.f.store.deleteSession(gone).outcome).toBe("session_deleted");
    send(b, 2, `record:${id}`);
    bring(path, a, exportOf(b));
    expect(partsOf(a, id)).toEqual(partsOf(b, id));
  });
});
