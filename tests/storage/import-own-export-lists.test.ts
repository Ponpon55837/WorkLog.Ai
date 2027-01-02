// A computer that takes its own export back is left as it was, also where a record's summary and the rows of its decisions
// or next steps do not agree: neither side of such an import is newer, so nothing is replaced. Synthetic data only.
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import {
  PROJECT_DATA_TABLES,
  type ProjectDataExport,
  type ProjectDataImportStrategy,
} from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { IMPORT_PATHS, importThrough } from "../helpers/import-paths.js";
import { everyProject } from "../helpers/every-project.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const undo: Array<() => void> = [];
afterEach(() => {
  for (const step of undo.splice(0).reverse()) step();
});

function database() {
  const directory = makeTemporaryDirectory("wi-own-export-");
  undo.push(() => rmSync(directory, { recursive: true, force: true }));
  const root = join(directory, "project");
  mkdirSync(root);
  const path = join(directory, "data.sqlite");
  const store = new WorkIntelligenceStore(path);
  undo.push(() => store.close());
  const using = <T>(run: (db: DatabaseSync) => T): T => {
    const db = new DatabaseSync(path);
    try {
      return run(db);
    } finally {
      db.close();
    }
  };
  const all = () =>
    using((db) =>
      Object.fromEntries(
        PROJECT_DATA_TABLES.map((table) => [table, db.prepare(`SELECT * FROM ${table} ORDER BY id`).all()]),
      ),
    );
  return { store, root, using, all, file: () => store.exportProjectData(everyProject(store)) };
}

const ITEMS = ["First", "Second", "Third"];

/** A record with three decisions, the second one reviewed or not, and three next steps. */
function recorded(reviewed: boolean) {
  const made = database();
  const project = made.store.addProject("Lists", made.root);
  made.store.updateProject(project.id, { status: "tracked" });
  const result = made.store.finalizeSession({
    projectRoot: made.root,
    idempotencyKey: "lists",
    title: "Lists",
    summary: "Synthetic.",
    completedAt: "2031-01-01T00:00:00.000Z",
    workSummary: {
      outcomes: ["Done"],
      scope: [],
      decisions: ITEMS.map((text) => ({ text: `${text} decision`, origin: "agent_autonomous" as const })),
      verification: [],
      nextSteps: ITEMS.map((text) => `${text} step`),
    },
  });
  if (result.outcome !== "finalized") throw new Error(JSON.stringify(result));
  if (reviewed) {
    const [{ id }] = made.using((db) =>
      db.prepare("SELECT id FROM session_decisions WHERE position = 1").all(),
    ) as unknown as [{ id: string }];
    made.store.reviewSessionDecision({ projectRoot: made.root, decisionId: id, reviewStatus: "confirmed" });
  }
  return made;
}

const SECTIONS = ["decisions", "nextSteps"] as const;
const REWRITES: Record<string, (list: string[]) => string[]> = {
  "as it was": (list) => list,
  "one fewer": ([first, , third]) => [first!, third!],
  none: () => [],
  "another order": (list) => [...list].reverse(),
  "one worded anew": ([first, , third]) => [first!, "Worded anew", third!],
  "one more": (list) => [...list, "Added"],
  "one twice": ([first, second]) => [first!, first!, second!],
};

/** The file with the list of its summary rewritten and the rows of that list left as they are. */
function rewritten(file: ProjectDataExport, section: (typeof SECTIONS)[number], rewrite: (list: string[]) => string[]) {
  const bundle = structuredClone(file);
  const [session] = bundle.tables.sessions;
  const summary = JSON.parse(String(session!.work_summary_json)) as Record<string, string[]>;
  session!.work_summary_json = JSON.stringify({ ...summary, [section]: rewrite(summary[section]!) });
  return bundle;
}

const CASES = SECTIONS.flatMap((section) =>
  Object.keys(REWRITES).flatMap((rewrite) =>
    [false, true].flatMap((reviewed) =>
      IMPORT_PATHS.flatMap((path) =>
        (["merge", "newer-wins"] as const).map(
          (strategy): [string, string, string, (typeof IMPORT_PATHS)[number], ProjectDataImportStrategy] => [
            section,
            rewrite,
            reviewed ? "reviewed" : "pending",
            path,
            strategy,
          ],
        ),
      ),
    ),
  ),
);

describe("an import of what the database already holds", () => {
  it.each(CASES)("changes nothing: %s %s, %s (%s, %s)", (section, rewrite, reviewed, path, strategy) => {
    const source = recorded(reviewed === "reviewed");
    const file = rewritten(source.file(), section as (typeof SECTIONS)[number], REWRITES[rewrite]!);
    const target = database();
    importThrough(path, target.store, file, { strategy });
    const first = target.all();
    expect(first.session_decisions).toHaveLength(3);

    for (const again of [target.file(), file]) {
      const preview = target.store.previewProjectDataImport({ bundle: again, strategy });
      const result = importThrough(path, target.store, again, { strategy });
      expect({ ...target.all() }).toEqual(first);
      expect([preview.writesData, result.changed]).toEqual([false, false]);
    }
  });

  it.each(
    IMPORT_PATHS.flatMap((path) => (["merge", "newer-wins"] as const).map((strategy) => [path, strategy] as const)),
  )("changes nothing: decisions stored before a masking rule (%s, %s)", (path, strategy) => {
    const target = database();
    importThrough(path, target.store, rewritten(recorded(false).file(), "decisions", REWRITES["one fewer"]!), {});
    const secret = `ghp_${"A1b2".repeat(9)}`;
    target.using((db) => {
      db.prepare("UPDATE session_decisions SET text = replace(text, 'decision', ?)").run(secret);
      db.prepare("UPDATE sessions SET work_summary_json = replace(work_summary_json, 'decision\"', ?)").run(
        `${secret}"`,
      );
    });
    const before = target.all();
    expect(JSON.stringify(before.session_decisions)).toContain(`Second ${secret}`);
    expect(JSON.stringify(before.sessions)).toContain(`Third ${secret}`);

    importThrough(path, target.store, target.file(), { strategy });
    expect(target.all().session_decisions).toEqual(before.session_decisions);
  });

  it.each<[string, (row: Record<string, unknown>) => void]>([
    ["position", (row) => (row.position = 7)],
    ["time it left the list", (row) => (row.retired_at = "2031-01-02T00:00:00.000Z")],
    ["words", (row) => (row.text = "Other words")],
  ])("takes the newer review of a decision, not the %s the file has for it", (_name, change) => {
    const source = recorded(false);
    const target = database();
    importThrough("bundle", target.store, source.file(), {});
    const decisions = () =>
      target.using((db) =>
        db.prepare("SELECT id, position, retired_at, text, review_status FROM session_decisions ORDER BY id").all(),
      );
    const before = decisions();
    const project = source.store.listProjects()[0]!;
    const id = String(before.find((row) => row.position === 1)!.id);
    source.store.reviewSessionDecision({ projectRoot: project.rootPath, decisionId: id, reviewStatus: "confirmed" });
    const file = source.file();
    change(file.tables.session_decisions.find((row) => row.id === id)!);

    importThrough("bundle", target.store, file, { strategy: "newer-wins" });

    expect(decisions()).toEqual(before.map((row) => (row.id === id ? { ...row, review_status: "confirmed" } : row)));
  });
});
