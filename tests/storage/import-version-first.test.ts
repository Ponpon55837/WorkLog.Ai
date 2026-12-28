import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ProjectDataExport } from "../../packages/core/src/index.js";
import {
  LATEST_SCHEMA_VERSION,
  MAX_IMPORT_ROW_BYTES,
  ProjectDataTransferError,
} from "../../packages/storage/src/index.js";
import { OLDEST_IMPORTABLE_EXPORT_SCHEMA_VERSION } from "../../packages/storage/src/project-data-transfer.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { IMPORT_PATHS, importInputThrough, type ImportPath } from "../helpers/import-paths.js";
import { seedProjectDataWorld } from "./project-data-world.js";
import { everyProject } from "../helpers/every-project.js";

// #659: a file is judged by its version before anything else in it, wherever its keys stand. Synthetic data only.

type File = Record<string, unknown> & { tables: Record<string, Array<Record<string, unknown>>> };

const UNSUPPORTED = [
  OLDEST_IMPORTABLE_EXPORT_SCHEMA_VERSION - 1,
  LATEST_SCHEMA_VERSION + 1,
  -1,
  0,
  101,
  Number.MAX_SAFE_INTEGER,
];
/** Each makes a file of a supported version `invalid_input` on both paths. */
const FAULTS: Record<string, (file: File) => void> = {
  "a JSON column of another shape": (file) => (file.tables.knowledge![0]!.tags_json = "{}"),
  "a JSON column that is no JSON": (file) => (file.tables.knowledge![0]!.tags_json = "{"),
  "a cell that is a list": (file) => (file.tables.knowledge![0]!.title = []),
  "a row without its ID": (file) => delete file.tables.sessions![0]!.id,
  "a time that is none": (file) => (file.tables.knowledge![0]!.created_at = "yesterday"),
  "an unknown table": (file) => (file.tables.other = []),
  "a missing table": (file) => delete file.tables.sessions,
  "another format": (file) => (file.format = "other"),
  "a later format version": (file) => (file.formatVersion = 3),
  "no tables": (file) => delete (file as Partial<File>).tables,
};

const directory = mkdtempSync(join(tmpdir(), "work-intelligence-version-first-"));
let store: WorkIntelligenceStore;
let world: ProjectDataExport;

/** The file with its version before every other key, or after them. */
function placed(file: File, version: unknown, place: "first" | "last"): ProjectDataExport {
  const { schemaVersion: _version, ...rest } = file;
  const own = version === undefined ? {} : { schemaVersion: version };
  return (place === "first" ? { ...own, ...rest } : { ...rest, ...own }) as unknown as ProjectDataExport;
}

function refusal(path: ImportPath, bundle: ProjectDataExport): string | undefined {
  try {
    store.previewProjectDataImport(importInputThrough(path, bundle));
  } catch (error) {
    if (error instanceof ProjectDataTransferError) return error.code;
    throw error;
  }
  return undefined;
}

beforeAll(() => {
  const seeded = seedProjectDataWorld(directory);
  world = seeded.store.exportProjectData(everyProject(seeded.store));
  seeded.store.close();
  store = new WorkIntelligenceStore(":memory:");
});

afterAll(() => {
  store.close();
  rmSync(directory, { recursive: true, force: true });
});

describe.each(IMPORT_PATHS)("the version of an import file (%s)", (path) => {
  describe.each(["first", "last"] as const)("as its %s key", (place) => {
    it.each(Object.entries(FAULTS))("outranks %s", (_fault, damage) => {
      const file = structuredClone(world) as unknown as File;
      damage(file);
      expect(refusal(path, placed(file, LATEST_SCHEMA_VERSION, place))).toBe("invalid_input");
      for (const version of UNSUPPORTED)
        expect(refusal(path, placed(file, version, place)), String(version)).toBe("unsupported_schema");
    });

    it("is no version when it is absent or no number, whatever else the file has", () => {
      const damaged = structuredClone(world) as unknown as File;
      FAULTS["a JSON column of another shape"]!(damaged);
      for (const file of [world as unknown as File, damaged])
        for (const version of [undefined, null, String(LATEST_SCHEMA_VERSION + 1), [99], {}, true])
          expect(refusal(path, placed(file, version, place)), JSON.stringify(version)).toBe("invalid_input");
    });
  });

  it("is taken at both ends of the supported range", () => {
    for (const version of [OLDEST_IMPORTABLE_EXPORT_SCHEMA_VERSION, LATEST_SCHEMA_VERSION])
      expect(refusal(path, placed(world as unknown as File, version, "last")), String(version)).toBeUndefined();
  });
});

it("outranks a row over the stream's size limit once the version was read", () => {
  const file = structuredClone(world) as unknown as File;
  file.tables.knowledge![0]!.body = "a".repeat(MAX_IMPORT_ROW_BYTES);
  expect(refusal("stream", placed(file, LATEST_SCHEMA_VERSION + 1, "first"))).toBe("unsupported_schema");
});

it("reports the first of two bad rows of a table on both paths", () => {
  const bundle = structuredClone(world);
  expect(bundle.tables.sessions.length).toBeGreaterThan(1);
  for (const row of bundle.tables.sessions) row.work_summary_json = "5";
  for (const path of IMPORT_PATHS)
    expect(() => store.previewProjectDataImport(importInputThrough(path, bundle)), path).toThrow(
      "tables.sessions[0].work_summary_json",
    );
});
