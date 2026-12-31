import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ProjectDataExport } from "../../packages/core/src/index.js";
import { LATEST_SCHEMA_VERSION } from "../../packages/storage/src/schema-migrations.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { IMPORT_PATHS, importThrough } from "../helpers/import-paths.js";
import { seedProjectDataWorld } from "./project-data-world.js";
import { everyProject } from "../helpers/every-project.js";

// The minimal repro of the red team of #659, whole: each file it found refused, or taken and then failing a read.
// Synthetic data only.

type Tables = ProjectDataExport["tables"];
interface Case {
  edit: (bundle: ProjectDataExport) => void;
  use?: (store: WorkIntelligenceStore, tables: Tables) => unknown;
  /** The error code of the import, for a file that is to be refused. */
  refused?: string;
}

const mergeIntoFiles: Case["use"] = (store, { sessions }) =>
  store.updateSessionMetadata({
    sessionId: String(sessions[0]!.id),
    changedFilesMode: "merge",
    changedFiles: ["b.ts"],
  });

const CASES: Record<string, Case> = {
  "H1 decisions with an origin in an update log": {
    edit: ({ tables }) => {
      tables.session_work_summary_updates[0]!.work_summary_json =
        '{"decisions":[{"text":"a","origin":"user_requested"}]}';
    },
  },
  "M1 a newer version with a column out of shape": {
    edit: (bundle) => {
      bundle.schemaVersion = LATEST_SCHEMA_VERSION + 1;
      bundle.tables.knowledge[0]!.tags_json = "{}";
    },
    refused: "unsupported_schema",
  },
  "M2 JSON null for the sources of the files": {
    edit: ({ tables }) => tables.sessions.forEach((row) => (row.changed_files_provenance_json = "null")),
    use: mergeIntoFiles,
  },
  "M2 JSON null for the changes of the files": {
    edit: ({ tables }) => tables.sessions.forEach((row) => (row.changed_file_changes_json = "null")),
    use: mergeIntoFiles,
  },
  "M3 a page section without its Sessions": {
    edit: ({ tables }) =>
      tables.knowledge_pages.forEach((row) => (row.sections_json = '[{"heading":"a","content":"b"}]')),
    use: (store, { sessions }) => sessions.map(({ id }) => store.getSessionVoidImpact(String(id))),
  },
  "L1 a changed field named like a JSON path": {
    edit: ({ tables }) => tables.knowledge_audit.forEach((row) => (row.changed_fields_json = '["$x"]')),
    use: (store, { knowledge }) =>
      knowledge.map(({ id }) => store.getKnowledgeHistory({ knowledgeId: String(id), view: "changes" })),
  },
};

const directory = mkdtempSync(join(tmpdir(), "work-intelligence-red-team-repro-"));
const stores: WorkIntelligenceStore[] = [];
let file: ProjectDataExport;

beforeAll(() => {
  const { store } = seedProjectDataWorld(directory);
  stores.push(store);
  file = store.exportProjectData(everyProject(store));
});

afterAll(() => {
  for (const store of stores) store.close();
  rmSync(directory, { recursive: true, force: true });
});

describe.each(IMPORT_PATHS)("the red team's minimal repro (%s)", (path) => {
  it.each(Object.entries(CASES))("%s", (_name, { edit, use, refused }) => {
    const bundle = structuredClone(file);
    edit(bundle);
    const store = new WorkIntelligenceStore(":memory:");
    stores.push(store);
    const run = () => importThrough(path, store, bundle);
    if (refused) {
      expect(run).toThrow(expect.objectContaining({ code: refused }));
      expect(store.listProjects()).toEqual([]);
      return;
    }
    run();
    for (const project of store.listProjects()) store.updateProject(project.id, { status: "tracked" });
    expect(() => use?.(store, bundle.tables)).not.toThrow();
  });
});
