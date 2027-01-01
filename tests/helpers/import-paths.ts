// Runs one import through the whole-bundle path or the streaming file path, so a merge rule is tested on both.
import { Buffer } from "node:buffer";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach } from "vitest";
import type { ProjectDataExport, ProjectDataImportInput } from "../../packages/core/src/index.js";
import {
  readProjectDataImportBytes,
  type ValidatedProjectDataImport,
  type WorkIntelligenceStore,
} from "../../packages/storage/src/index.js";
import { importChoosing } from "./import-choices.js";
import { makeTemporaryDirectory } from "./temporary-directory.js";

export const IMPORT_PATHS = ["bundle", "stream"] as const;
export type ImportPath = (typeof IMPORT_PATHS)[number];

const spillDirectories: string[] = [];
const streamed: ValidatedProjectDataImport[] = [];

afterEach(() => {
  for (const input of streamed.splice(0)) input.dispose();
  for (const directory of spillDirectories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

/** The import request `path` hands the store for `bundle`: the bundle itself, or the streaming reader's rows. */
export function importInputThrough(
  path: ImportPath,
  bundle: ProjectDataExport,
  options: Omit<ProjectDataImportInput, "bundle"> = {},
): ProjectDataImportInput | ValidatedProjectDataImport {
  if (path === "bundle") return { bundle, ...options };
  const directory = makeTemporaryDirectory("wi-import-path-");
  spillDirectories.push(directory);
  const bytes = Buffer.from(JSON.stringify({ bundle, ...options }));
  const input = readProjectDataImportBytes(bytes, { envelope: "request", spillPath: join(directory, "import.spill") });
  streamed.push(input);
  return input;
}

export function importThrough(
  path: ImportPath,
  store: WorkIntelligenceStore,
  bundle: ProjectDataExport,
  options: Omit<ProjectDataImportInput, "bundle"> = {},
) {
  return importChoosing(store, importInputThrough(path, bundle, options));
}
