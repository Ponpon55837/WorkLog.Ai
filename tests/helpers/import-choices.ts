// Imports whose file has records that differ on both sides: every one takes what `take` says, but for the picks.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  ImportChoices,
  ImportDifferenceRow,
  ImportTake,
  ProjectDataImportInput,
  ProjectDataImportPreview,
  ProjectDataImportResult,
} from "../../packages/core/src/index.js";
import {
  ProjectDataTransferError,
  ValidatedProjectDataImport,
  type WorkIntelligenceStore,
} from "../../packages/storage/src/index.js";

type ImportRequest = ProjectDataImportInput | ValidatedProjectDataImport;

export function choicesOf(
  { differences }: ProjectDataImportPreview,
  take: ImportTake,
  picks: ImportChoices["picks"] = [],
): ImportChoices | undefined {
  if (!differences) return undefined;
  const cells = new Map(
    differences.groups.map(({ projectId, table }) => [`${table} ${projectId}`, { projectId, table, take }]),
  );
  return { digest: differences.digest, rules: [...cells.values()], picks };
}

function withChoices(input: ImportRequest, choices: ImportChoices | undefined): ImportRequest {
  if (!choices) return input;
  if (!(input instanceof ValidatedProjectDataImport)) return { ...input, choices };
  const { bundle: _bundle, ...options } = input.input;
  return input.withOptions({ ...options, choices });
}

/** Every page of the differences of a preview, which is what a person is shown. */
export function previewWithDifferences(
  store: WorkIntelligenceStore,
  input: ImportRequest,
): { preview: ProjectDataImportPreview; rows: ImportDifferenceRow[] } {
  const directory = mkdtempSync(join(tmpdir(), "wi-differences-"));
  try {
    const preview = store.previewProjectDataImport(input, directory);
    const rows: ImportDifferenceRow[] = [];
    let cursor: string | undefined;
    while (preview.differences) {
      const options = { expectedPlanDigest: preview.planDigest };
      const page = store.listImportDifferences(directory, { options, ...(cursor ? { cursor } : {}) })!;
      rows.push(...page.items);
      if (!("nextCursor" in page.completeness)) break;
      cursor = page.completeness.nextCursor;
    }
    return { preview, rows };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

const asksFirst = (error: unknown): boolean =>
  error instanceof ProjectDataTransferError && error.code === "import_choices_required";

/** `asked` are the differences the preview listed. By default nothing is chosen, so each keeps the row that is here. */
export function importChoosing(
  store: WorkIntelligenceStore,
  input: ImportRequest,
  take: ImportTake = "undecided",
  picks?: ImportChoices["picks"],
): ProjectDataImportResult & { asked: ImportDifferenceRow[] } {
  try {
    return { ...store.importProjectData(input), asked: [] };
  } catch (error) {
    if (!asksFirst(error)) throw error;
  }
  const { preview, rows } = previewWithDifferences(store, input);
  return { ...store.importProjectData(withChoices(input, choicesOf(preview, take, picks))), asked: rows };
}
