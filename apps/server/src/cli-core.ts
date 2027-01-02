import { mkdirSync, statSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import type {
  DatabaseBackup,
  ProjectDataExportResult,
  ProjectDataImportInput,
  ImportTake,
  ProjectDataCounts,
  ProjectDataImportPreview,
  ProjectDataImportResult,
  ProjectDataImportStrategy,
  ProjectPathRemap,
} from "@work-intelligence/core";
import { isMissingProjectRoot, PROJECT_DATA_IMPORT_STRATEGIES, storedTimeFindingLine } from "@work-intelligence/core";
import {
  assertNodeSqliteSupported,
  maintainDatabase,
  PROJECTIONS,
  rebuildProjections,
  redactDatabase,
  repairStoredTimes,
  storedTimeRepairGuidance,
  canonicalizeProjectRoot,
  databaseBackupList,
  deleteDatabaseBackup,
  initializeWorkIntelligenceDatabase,
  conflictsInLanguage,
  ProjectDataImportSyntaxError,
  ProjectDataTransferError,
  readProjectDataImportFile,
  restoreDatabase,
  RestoreDatabaseError,
  ValidatedProjectDataImport,
  WorkIntelligenceStore,
  type BackupRetentionOptions,
  type DatabaseMaintenanceResult,
  type DatabaseRedactionResult,
  type PrivateBlockCleanupScope,
  type ProjectionRebuildResult,
  type StoredTimeReadingInput,
  type StoredTimeReadingWarning,
  type StoredTimeRepairResult,
  type RestorePathRemap,
} from "@work-intelligence/storage";
import { commandName } from "@work-intelligence/shared";
import { processLanguage, type DisplayLanguage } from "../../../scripts/entry/display-language.mjs";
import { STANDALONE } from "@work-intelligence/shared/database-location";
import { describeError } from "@work-intelligence/shared/language-error";
import { isSideFileName } from "@work-intelligence/shared/sqlite-side-files";
import { createStorageRiskClassifier, upgradeAllowedAt } from "@work-intelligence/shared/storage-risk-node";
import {
  asksForHelp,
  cliDashHelp,
  checkCliArgs,
  isHelpFlag,
  type CliOptionSpec,
  type ParsedCliArgs,
} from "./cli-args.js";
import { CLI_TEXT, COMMAND_SUMMARIES } from "./cli-text.js";
import { databasePath, repositoryRoot, storeOptions } from "./config.js";
import {
  diagnoseDatabaseInUse,
  isDatabaseInUseError,
  type DatabaseBusyDiagnosisDependencies,
} from "./database-busy-diagnosis.js";
import { MAX_PROJECT_IMPORT_BYTES, projectExportRefusal, MAX_PROJECT_IMPORT_MIB } from "./http.js";
import { createTransferDirectory, removeTransferDirectory, transferRoot } from "./transfer-workspace.js";
import { runTrackCommand, type TrackCliDependencies } from "./track-cli.js";
import { defaultUsageScanContext, type UsageScanContext } from "./usage-scan.js";
import { runUsageCommand } from "./usage-cli.js";

const NO_PARSED_ARGS: ParsedCliArgs = {
  kind: "ok",
  flags: new Set(),
  values: new Map(),
  valuedInOrder: [],
  positionals: [],
};
const OPTIONS_HELP = {
  "repair-instants": CLI_TEXT.repairOptions,
  export: CLI_TEXT.exportOptions,
  import: CLI_TEXT.importOptions,
  restore: CLI_TEXT.restoreOptions,
} as const;

const COMMAND_OPTIONS: Readonly<Record<string, CliOptionSpec>> = {
  maintain: {},
  projections: {},
  "repair-instants": { valued: ["--read", "--read-hex", "--as"], emptyAllowed: ["--read"] },
  backup: {},
  backups: { valued: ["--delete"] },
  redact: {
    flags: ["--apply", "--dry-run", "--private-blocks", "--all"],
    valued: ["--project", "--session", "--before", "--field"],
  },
  export: { flags: ["--all"], valued: ["--project", "--out"] },
  import: { flags: ["--dry-run"], valued: ["--project", "--remap-root", "--strategy", "--take-back", "--differences"] },
  restore: { valued: ["--remap-root"] },
};

export function databaseUsage(
  standalone: boolean | undefined,
  subcommand: string | undefined,
  language: DisplayLanguage,
): string {
  const commands = COMMAND_SUMMARIES[language]
    .filter(([script]) => !subcommand || script.split(" ")[0]?.replace(/^db:/, "") === subcommand)
    .map(([script, summary]) => {
      const [name = script, ...rest] = script.split(" ");
      return [[commandName(name, standalone), ...rest].join(" "), summary] as const;
    });
  const width = Math.max(...commands.map(([command]) => command.length));
  const lines = `${CLI_TEXT.usageHeading[language]()}
${commands.map(([command, summary]) => `  ${command.padEnd(width)}  ${summary}`).join("\n")}`;
  const restoreNote = CLI_TEXT.restoreNote[language](
    (standalone ?? STANDALONE) ? commandName("start", true) : CLI_TEXT.standaloneStartOr[language](),
  );
  const dashHelp = cliDashHelp(language);
  if (subcommand) {
    const options = OPTIONS_HELP[subcommand as keyof typeof OPTIONS_HELP];
    return [lines, options?.[language](), subcommand === "restore" ? restoreNote : undefined, dashHelp]
      .filter(Boolean)
      .join("\n\n");
  }
  return `${lines}

${CLI_TEXT.exportOptions[language]()}

${CLI_TEXT.importOptions[language]()}

${CLI_TEXT.restoreOptions[language]()}

${restoreNote}

${dashHelp}`;
}

function formatBackupSize(bytes: number): string {
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  let size = bytes;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  return `${unit === 0 ? size : size.toFixed(1)} ${units[unit]}`;
}

function printBackupList(
  backups: DatabaseBackup[],
  keep: number,
  automaticKeep: number,
  print: (message: string) => void,
  language: DisplayLanguage,
): void {
  print(CLI_TEXT.backupListHeading[language](automaticKeep, keep));
  if (backups.length === 0) {
    print(CLI_TEXT.noBackups[language]());
  }
  for (const backup of backups) {
    const kind = CLI_TEXT.backupKind[language](backup.kind);
    print(`${kind} | ${backup.createdAt} | ${formatBackupSize(backup.bytes)} | ${backup.fileName}`);
  }
  const totalBytes = backups.reduce((total, backup) => total + backup.bytes, 0);
  print(CLI_TEXT.backupTotal[language](backups.length, formatBackupSize(totalBytes)));
}

function fail(message: string): never {
  throw new Error(message);
}

function decodeHexText(hex: string): string | undefined {
  if (!/^(?:[0-9a-fA-F]{2})+$/.test(hex)) return undefined;
  const text = Buffer.from(hex, "hex").toString("utf8");
  return Buffer.from(text, "utf8").toString("hex") === hex.toLowerCase() ? text : undefined;
}

/** Each `--read` (or `--read-hex`) followed by its own `--as`, in the order given. */
function readingPairs(
  options: ReadonlyArray<{ name: string; value: string }>,
  language: DisplayLanguage,
): StoredTimeReadingInput[] | { error: string } {
  const pairs: StoredTimeReadingInput[] = [];
  let text: string | undefined;
  for (const { name, value } of options) {
    if (name === "--as") {
      if (text === undefined) return { error: CLI_TEXT.asWithoutRead[language](value) };
      pairs.push({ read: text, as: value });
      text = undefined;
      continue;
    }
    if (text !== undefined) return { error: CLI_TEXT.readNeedsAsFirst[language](JSON.stringify(text)) };
    text = name === "--read-hex" ? decodeHexText(value) : value;
    if (text === undefined) return { error: CLI_TEXT.badHex[language](value) };
  }
  return text === undefined ? pairs : { error: CLI_TEXT.readNeedsAs[language](JSON.stringify(text)) };
}

function storedTimeReadingWarningLine(warning: StoredTimeReadingWarning, language: DisplayLanguage): string {
  return warning.kind === "started_after_completed"
    ? CLI_TEXT.startedAfterCompleted[language](warning.sessionId, warning.startedAt, warning.completedAt)
    : CLI_TEXT.completedBeforeCreated[language](warning.sessionId, warning.completedAt, warning.createdAt);
}

function parseRemap(value: string | undefined, language: DisplayLanguage): RestorePathRemap {
  const separator = value?.lastIndexOf("=") ?? -1;
  if (!value || separator <= 0 || separator === value.length - 1) {
    fail(CLI_TEXT.remapFormat[language]());
  }
  return { from: value.slice(0, separator), to: value.slice(separator + 1) };
}

// The two location messages are the way out of a restore or repair refused for where the database is (#666).
function restoreHere(
  options: Omit<Parameters<typeof restoreDatabase>[0], "databasePath" | "initializeStaging">,
  language: DisplayLanguage,
) {
  try {
    return restoreDatabase({
      ...options,
      databasePath,
      initializeStaging: (database) => initializeWorkIntelligenceDatabase(database, ":memory:"),
      backup: storeOptions.backup,
    });
  } catch (error) {
    if (error instanceof RestoreDatabaseError && error.code === "RESTORE_UPGRADE_NOT_ALLOWED") {
      fail(CLI_TEXT.restoreLocation[language](databasePath));
    }
    throw error;
  }
}

function withStore<T>(task: (store: WorkIntelligenceStore) => T): T {
  const store = new WorkIntelligenceStore(databasePath, storeOptions);
  try {
    return task(store);
  } finally {
    store.close();
  }
}

function totalCounts(counts: ProjectDataImportPreview["additions"]): number {
  return Object.values(counts).reduce((total, count) => total + (count ?? 0), 0);
}

function findProjectId(
  projects: Array<{ id: string; name: string }>,
  value: string,
  language: DisplayLanguage,
): string {
  const matches = projects.filter((project) => project.id === value || project.name === value);
  if (matches.length === 0) {
    fail(CLI_TEXT.projectNotFound[language](value));
  }
  if (matches.length > 1) {
    fail(CLI_TEXT.projectNameNotUnique[language](value));
  }
  return matches[0]?.id ?? fail(CLI_TEXT.projectNotFound[language](value));
}

function defaultPortableFileName(
  projectIds: readonly string[],
  everyProject: boolean,
  invocationDirectory: string,
): string {
  const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  const single = projectIds[0]?.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 8) || "data";
  const chosen = projectIds.length > 1 ? `${projectIds.length}-projects` : `project-${single}`;
  const suffix = everyProject ? "all-projects" : chosen;
  return resolve(invocationDirectory, `work-intelligence-${suffix}-${stamp}.json`);
}

/** Writes the projects named, or without a name every project there is now. */
function writePortableExport(
  store: WorkIntelligenceStore,
  names: readonly string[],
  output: string | undefined,
  invocationDirectory: string,
  language: DisplayLanguage,
): { target: string } & ProjectDataExportResult {
  const projects = store.listProjects().map(({ id, name }) => ({ id, name }));
  if (projects.length === 0) fail(CLI_TEXT.noProjects[language]());
  const everyProject = names.length === 0;
  const projectIds = everyProject
    ? projects.map(({ id }) => id)
    : [...new Set(names.map((name) => findProjectId(projects, name, language)))];
  const target = output ?? defaultPortableFileName(projectIds, everyProject, invocationDirectory);
  mkdirSync(resolve(target, ".."), { recursive: true, mode: 0o700 });
  try {
    return { target, ...store.writeProjectDataExport({ projectIds }, target, MAX_PROJECT_IMPORT_BYTES) };
  } catch (error) {
    const refusal =
      error instanceof ProjectDataTransferError ? projectExportRefusal(error, projectIds.length, language) : undefined;
    if (refusal) fail(refusal);
    throw error;
  }
}

function readPortableImport(source: string, directory: string, language: DisplayLanguage): ValidatedProjectDataImport {
  if (statSync(source).size > MAX_PROJECT_IMPORT_BYTES)
    fail(CLI_TEXT.importFileTooLarge[language](MAX_PROJECT_IMPORT_MIB));
  try {
    return readProjectDataImportFile(source, { envelope: "bundle", spillPath: join(directory, "import.spill") });
  } catch (error) {
    if (error instanceof ProjectDataImportSyntaxError) {
      fail(error.kind === "invalid_json" ? CLI_TEXT.invalidJson[language]() : error.describe(language));
    }
    if (error instanceof ProjectDataTransferError) fail(error.wholeText?.()[language] ?? error.describe(language));
    throw error;
  }
}

/** The import options as they were typed: a project is still a name or an id. */
interface ImportChoices {
  project: string | undefined;
  takeBack: readonly string[];
  strategy: ProjectDataImportStrategy | undefined;
  remap: ProjectPathRemap[];
  /** The side every difference takes; undefined leaves them all. */
  differences: DifferencesTake | undefined;
}

const DIFFERENCES_TAKES = ["newer", "local", "file"] as const satisfies readonly ImportTake[];
type DifferencesTake = (typeof DIFFERENCES_TAKES)[number];

function differencesTake(values: readonly string[] = [], language: DisplayLanguage): DifferencesTake | undefined {
  const take = DIFFERENCES_TAKES.find((value) => value === values[0]);
  if (values.length > 1 || (values.length === 1 && !take)) fail(CLI_TEXT.differenceValues[language]());
  return take;
}

function importChoices(values: ReadonlyMap<string, readonly string[]>, language: DisplayLanguage): ImportChoices {
  const projectValues = values.get("--project") ?? [];
  const strategyValues = values.get("--strategy") ?? [];
  if (projectValues.length > 1 || strategyValues.length > 1) fail(CLI_TEXT.projectAndStrategyOnce[language]());
  const strategy = strategyValues[0] as ProjectDataImportStrategy | undefined;
  if (strategy && !PROJECT_DATA_IMPORT_STRATEGIES.includes(strategy)) fail(CLI_TEXT.strategyValues[language]());
  const remap = (values.get("--remap-root") ?? []).map((value) => parseRemap(value, language));
  const differences = differencesTake(values.get("--differences"), language);
  return { project: projectValues[0], takeBack: values.get("--take-back") ?? [], strategy, remap, differences };
}

function importOptions(
  { project, takeBack, strategy, remap }: ImportChoices,
  bundle: ProjectDataImportInput["bundle"],
  language: DisplayLanguage,
): Omit<ProjectDataImportInput, "bundle"> {
  const fileProjects = bundle.tables.projects.map(({ id, name }) => ({ id: String(id), name: String(name) }));
  return {
    ...(project ? { projectId: findProjectId(fileProjects, project, language) } : {}),
    ...(remap.length > 0 ? { remap } : {}),
    ...(strategy ? { strategy } : {}),
    ...(takeBack.length > 0 ? { takeBack: takeBack.map((value) => findProjectId(fileProjects, value, language)) } : {}),
  };
}

/** Says what a restore put in place, and the rows of it that break a foreign key when there are any. */
function printRestored(
  result: ReturnType<typeof restoreDatabase>,
  print: (message: string) => void,
  language: DisplayLanguage,
): void {
  print(CLI_TEXT.restored[language](result.projects, result.sessions, result.schemaVersion));
  if (result.foreignKeyViolations > 0) {
    print(CLI_TEXT.restoredViolations[language](result.foreignKeyViolations));
  }
}

const tableCounts = (counts: ProjectDataCounts) => Object.entries(counts).map(([table, count]) => `${table} ${count}`);

function logReplacedLocal(
  counts: ProjectDataImportPreview["replacedLocal"],
  log: (message: string) => void,
  language: DisplayLanguage,
): void {
  const replaced = totalCounts(counts);
  if (replaced > 0) log(CLI_TEXT.replacedLocal[language](replaced));
}

const totalDifferences = ({ differences }: ProjectDataImportPreview) =>
  (differences?.groups ?? []).reduce((total, { count }) => total + count, 0);

function logDifferences(
  preview: ProjectDataImportPreview,
  take: DifferencesTake | undefined,
  log: (message: string) => void,
  language: DisplayLanguage,
): void {
  const count = totalDifferences(preview);
  if (count === 0) return;
  log(CLI_TEXT.differencesFound[language](count));
  log(take ? CLI_TEXT.differencesTake[language](take) : CLI_TEXT.differencesLeft[language]());
}

/** The options of the preview with the one choice made for all of its differences, and held to what it showed. */
function chosenOptions(
  { bundle: _bundle, ...options }: ProjectDataImportInput,
  { differences, planDigest }: ProjectDataImportPreview,
  take: ImportTake = "undecided",
): Omit<ProjectDataImportInput, "bundle"> {
  const cells = new Map(
    (differences?.groups ?? []).map(({ projectId, table }) => [`${table} ${projectId}`, { projectId, table, take }]),
  );
  return {
    ...options,
    expectedPlanDigest: planDigest,
    ...(differences ? { choices: { digest: differences.digest, rules: [...cells.values()], picks: [] } } : {}),
  };
}

function logTaken({ taken }: ProjectDataImportResult, log: (message: string) => void, language: DisplayLanguage): void {
  if (taken) log(CLI_TEXT.differencesTaken[language](taken.file, taken.local, taken.undecided));
}

function printImportResult(
  result: ProjectDataImportResult,
  print: (message: string) => void,
  language: DisplayLanguage,
): void {
  const { additions, updates, keptLocal, skipped, conflicts } = result;
  print(
    CLI_TEXT.imported[language](
      totalCounts(additions),
      totalCounts(updates),
      totalCounts(keptLocal),
      totalCounts(skipped),
      totalCounts(conflicts),
    ),
  );
  logTaken(result, print, language);
  logReplacedLocal(result.replacedLocal, print, language);
  if (result.backupFileName) print(CLI_TEXT.importBackup[language](result.backupFileName));
  if (result.changed) {
    print(CLI_TEXT.importedPaused[language]());
  } else {
    print(CLI_TEXT.importChangedNothing[language]());
  }
}

function printRewritten(
  print: (message: string) => void,
  { rewritten, unreadable }: StoredTimeRepairResult,
  language: DisplayLanguage,
): void {
  const counts = Object.entries(rewritten ?? {});
  if (counts.length > 0) print(CLI_TEXT.rewrittenHeading[language]());
  for (const [column, count] of counts) print(`  ${column} ${count}`);
  if (unreadable) print(CLI_TEXT.rewrittenUnreadable[language]());
}

/** What an import does beyond its rows: a sentence each, under the preview's own name for the count. */
const IMPORT_NOTES = [
  "conventionsWithdrawn",
  "conventionsBrought",
  "conventionsKeptLocal",
  "knowledgeForks",
  "knowledgeSessionCleared",
  "unreadableCells",
  "unreadableReplaced",
] as const;

function printImportPreview(
  preview: ProjectDataImportPreview,
  log: (message: string) => void,
  language: DisplayLanguage,
): void {
  log(CLI_TEXT.importProjects[language](preview.selectedProjects.map((project) => project.name)));
  for (const project of preview.selectedProjects) {
    const status = isLocalProjectFolder(project.rootPath)
      ? CLI_TEXT.folderFound[language]()
      : CLI_TEXT.folderNotFound[language]();
    log(CLI_TEXT.projectLocation[language](project.name, project.sourceRootPath, project.rootPath, status));
    const { name, id, deletedHere } = project;
    if (deletedHere) log(CLI_TEXT.projectDeletedHere[language](name, id, totalCounts(deletedHere)));
  }
  const { additions, skipped, conflicts, updates, keptLocal, renumbered, deletedAlone } = preview;
  if (totalCounts(deletedAlone) > 0) {
    log(CLI_TEXT.deletedAlone[language](totalCounts(deletedAlone), tableCounts(deletedAlone)));
  }
  log(CLI_TEXT.importCounts[language](totalCounts(additions), totalCounts(skipped), totalCounts(conflicts)));
  log(CLI_TEXT.importDetails[language](additions.projects ?? 0, additions.sessions ?? 0, additions.knowledge ?? 0));
  log(CLI_TEXT.strategy[language](preview.strategy === "newer-wins"));
  log(CLI_TEXT.importChanges[language](totalCounts(updates), totalCounts(keptLocal), totalCounts(renumbered)));
  logReplacedLocal(preview.replacedLocal, log, language);
  if (preview.notCarried) {
    log(CLI_TEXT.notCarried[language](totalCounts(preview.notCarried), tableCounts(preview.notCarried)));
  }
  for (const note of IMPORT_NOTES) {
    const count = preview[note];
    if (count) log(CLI_TEXT[note][language](count));
  }
  for (const remap of preview.autoRemaps) log(CLI_TEXT.autoRemap[language](remap.from, remap.to, remap.snapshots));
  for (const group of conflictsInLanguage(preview, language).conflictGroups) {
    const category = CLI_TEXT.conflictCategory[language](group.category);
    log(CLI_TEXT.conflictGroup[language](category, group.table, group.count, group.reason, group.sampleIds));
  }
}

function isLocalProjectFolder(path: string): boolean {
  if (!isAbsolute(path) || path.includes("\0")) return false;
  try {
    return statSync(canonicalizeProjectRoot(path)).isDirectory();
  } catch {
    return false;
  }
}

/** Whether an import has nothing to ask about a project's folder: it is here, or the file has none to move. */
function hasImportLocation(project: ProjectDataImportPreview["selectedProjects"][number]): boolean {
  return isMissingProjectRoot(project.sourceRootPath) || isLocalProjectFolder(project.rootPath);
}

/**
 * The root a chosen folder replaces. A placeholder here whose folder in the file is another project's keeps its own
 * root: the file's one moves.
 */
function importRootToMove(project: ProjectDataImportPreview["selectedProjects"][number]): string {
  return isMissingProjectRoot(project.rootPath) ? project.sourceRootPath : project.rootPath;
}

async function promptImportProjectLocation(
  project: ProjectDataImportPreview["selectedProjects"][number],
  language: DisplayLanguage,
): Promise<string> {
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await prompt.question(CLI_TEXT.askLocation[language](project.name, project.sourceRootPath));
  } finally {
    prompt.close();
  }
}

async function confirmPortableImport(language: DisplayLanguage): Promise<boolean> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    fail(CLI_TEXT.importNeedsTerminal[language]());
  }
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await prompt.question(CLI_TEXT.confirmImport[language]());
    return answer.trim().toLowerCase() === "yes";
  } finally {
    prompt.close();
  }
}

async function confirmBackupDeletion(
  backup: DatabaseBackup,
  isLastBackup: boolean,
  language: DisplayLanguage,
): Promise<boolean> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    fail(CLI_TEXT.deleteNeedsTerminal[language]());
  }
  console.log(CLI_TEXT.aboutToDelete[language](backup.fileName, CLI_TEXT.backupKind[language](backup.kind)));
  if (isLastBackup) {
    console.log(CLI_TEXT.lastBackup[language]());
  }
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await prompt.question(CLI_TEXT.confirmDelete[language]());
    return answer.trim().toLowerCase() === "yes";
  } finally {
    prompt.close();
  }
}

/** What a redaction did between a stored list and its rows: counts only. */
function redactionListLines(result: DatabaseRedactionResult, apply: boolean, language: DisplayLanguage): string[] {
  const { followedItems, followedRows, listedBlocksKept, unpairedTags } = result.lists ?? {};
  return [
    followedItems ? CLI_TEXT.followedItems[language](followedItems, apply) : "",
    listedBlocksKept ? CLI_TEXT.listedBlocksKept[language](listedBlocksKept) : "",
    followedRows ? CLI_TEXT.followedRows[language](followedRows, apply) : "",
    unpairedTags ? CLI_TEXT.unpairedTags[language](unpairedTags) : "",
  ].filter((line) => line !== "");
}

/** Whether a cleanup names the work summary and not both columns that keep earlier items of its lists. */
function namesSummaryWithoutRows(scope: PrivateBlockCleanupScope): boolean {
  const fields = new Set(scope.fields);
  return (
    fields.has("sessions.work_summary_json") &&
    !(fields.has("outstanding_items.text") && fields.has("session_decisions.text"))
  );
}

export interface DatabaseCliDependencies {
  withStore?: <T>(task: (store: WorkIntelligenceStore) => T) => T;
  /** Where `db:backups` looks: the backup folder alone, without opening the database (#677). */
  backupLocation?: { databasePath: string; backup?: BackupRetentionOptions };
  runMaintenance?: () => DatabaseMaintenanceResult;
  runRedaction?: (apply: boolean, privateBlocks?: PrivateBlockCleanupScope) => DatabaseRedactionResult;
  runStoredTimeRepair?: (readings: readonly StoredTimeReadingInput[]) => StoredTimeRepairResult;
  /** `db:projections rebuild`: the projections of this build when absent. */
  runProjectionRebuild?: (name?: string) => ProjectionRebuildResult[];
  invocationDirectory?: string;
  log?: (message: string) => void;
  error?: (message: string) => void;
  confirmPortableImport?: () => Promise<boolean>;
  chooseImportProjectLocation?: (project: ProjectDataImportPreview["selectedProjects"][number]) => Promise<string>;
  confirmBackupDeletion?: (backup: DatabaseBackup, isLastBackup: boolean) => Promise<boolean>;
  busyDiagnosis?: DatabaseBusyDiagnosisDependencies;
  track?: Pick<TrackCliDependencies, "isInteractive" | "confirm" | "port">;
  usage?: UsageScanContext;
  standalone?: boolean;
  /** Defaults to the language the process decided. */
  language?: DisplayLanguage;
}

export async function runDatabaseCli(
  argv: readonly string[] = process.argv.slice(2),
  dependencies: DatabaseCliDependencies = {},
): Promise<number> {
  // pnpm runs root scripts from the repo root, so a checkout resolves paths against INIT_CWD; a standalone command
  // runs where the user typed it and ignores an inherited INIT_CWD.
  const invocationDirectory =
    dependencies.invocationDirectory ?? (STANDALONE ? undefined : process.env.INIT_CWD) ?? process.cwd();
  const language = dependencies.language ?? processLanguage();
  const usage = databaseUsage(dependencies.standalone, undefined, language);
  const errorLine = (message: string): string => CLI_TEXT.errorLine[language](message);
  const commandText = (script: string): string => commandName(script, dependencies.standalone);
  const fromInvocation = (path: string): string => resolve(invocationDirectory, path);
  const runWithStore = dependencies.withStore ?? withStore;
  const backupLocation = dependencies.backupLocation ?? { databasePath, backup: storeOptions.backup };
  const listBackups = () => databaseBackupList(backupLocation.databasePath, backupLocation.backup);
  const runMaintenance =
    dependencies.runMaintenance ?? (() => maintainDatabase({ databasePath, backup: storeOptions.backup }));
  const runRedaction =
    dependencies.runRedaction ??
    ((apply: boolean, privateBlocks?: PrivateBlockCleanupScope) =>
      redactDatabase({
        databasePath,
        apply,
        backup: storeOptions.backup,
        ...(privateBlocks ? { privateBlocks } : {}),
      }));
  const runProjectionRebuild =
    dependencies.runProjectionRebuild ??
    ((name?: string) =>
      rebuildProjections({
        databasePath,
        projections: PROJECTIONS,
        ...(name === undefined ? {} : { name }),
        backupDirectory: storeOptions.backup?.directory,
      }));
  const runStoredTimeRepair =
    dependencies.runStoredTimeRepair ??
    ((readings: readonly StoredTimeReadingInput[]) =>
      repairStoredTimes({ databasePath, readings, backup: storeOptions.backup }));
  const print = dependencies.log ?? ((message: string) => console.log(message));
  const printError = dependencies.error ?? ((message: string) => console.error(message));
  const confirmImport = dependencies.confirmPortableImport ?? (() => confirmPortableImport(language));
  const chooseImportProjectLocation =
    dependencies.chooseImportProjectLocation ??
    ((project: ProjectDataImportPreview["selectedProjects"][number]) => promptImportProjectLocation(project, language));
  const confirmDeleteBackup =
    dependencies.confirmBackupDeletion ??
    ((backup: DatabaseBackup, isLastBackup: boolean) => confirmBackupDeletion(backup, isLastBackup, language));
  const [command, ...args] = argv;
  if (isHelpFlag(command)) {
    print(usage);
    return 0;
  }
  // Every command below reads or writes the database or its backups, some with their own `node:sqlite` connection
  // (redact, restore, maintain, repair-instants), so the Node.js minimum is checked once here, before any of them runs.
  // A subcommand's help (`track --help`, `db:restore -h`) is only text: each parser returns it for the same rule before
  // anything opens, so it skips the check.
  if (!asksForHelp(args)) {
    try {
      assertNodeSqliteSupported();
    } catch (error) {
      printError(errorLine(describeError(error, language)));
      return 1;
    }
  }
  if (command === "track") {
    return runTrackCommand(args, {
      withStore: runWithStore,
      invocationDirectory,
      standalone: dependencies.standalone,
      log: print,
      error: printError,
      language,
      ...dependencies.track,
    });
  }
  if (command === "usage") {
    return runUsageCommand(args, {
      withStore: runWithStore,
      invocationDirectory,
      standalone: dependencies.standalone,
      log: print,
      error: printError,
      context: dependencies.usage ?? defaultUsageScanContext(dirname(databasePath)),
      language,
    });
  }
  const optionSpec = command ? COMMAND_OPTIONS[command] : undefined;
  let parsed = NO_PARSED_ARGS;
  if (command && optionSpec) {
    const check = checkCliArgs(args, optionSpec, language);
    if (check.kind === "help") {
      print(databaseUsage(dependencies.standalone, command, language));
      return 0;
    }
    if (check.kind === "error") {
      printError(`${errorLine(check.message)}\n\n${databaseUsage(dependencies.standalone, command, language)}`);
      return 1;
    }
    parsed = check;
  }
  try {
    if (command === "maintain") {
      if (parsed.positionals.length > 0) {
        fail(CLI_TEXT.noArguments[language](commandText("db:maintain")));
      }
      const result = runMaintenance();
      print(
        CLI_TEXT.maintained[language](
          result.backupFileName,
          result.indexedSessions,
          result.indexedKnowledge,
          result.indexedChunks,
          result.indexedPaths,
        ),
      );
      print(CLI_TEXT.maintenanceRecorded[language]());
    } else if (command === "projections") {
      const [action, name, extra] = parsed.positionals;
      if (action !== "rebuild" || extra !== undefined) {
        fail(CLI_TEXT.projectionsUsage[language](commandText("db:projections")));
      }
      const results = runProjectionRebuild(name);
      if (results.length === 0) print(CLI_TEXT.noProjections[language]());
      for (const result of results) {
        const text = result.rebuilt ? CLI_TEXT.projectionRebuilt : CLI_TEXT.projectionNewer;
        print(text[language](result.name));
      }
    } else if (command === "repair-instants") {
      const usage = CLI_TEXT.repairUsage[language](commandText("db:repair-instants"));
      if (parsed.positionals.length > 0) fail(usage);
      const readings = readingPairs(parsed.valuedInOrder, language);
      if ("error" in readings) fail(`${readings.error}\n${usage}`);
      const result = runStoredTimeRepair(readings);
      if (result.upgraded) {
        printRewritten(print, result, language);
        for (const warning of result.warnings) print(storedTimeReadingWarningLine(warning, language));
        print(CLI_TEXT.upgraded[language]());
      } else if (result.remaining.length === 0) {
        print(CLI_TEXT.nothingToRepair[language]());
      } else {
        print(CLI_TEXT.remainingTimes[language](readings.length > 0));
        for (const finding of result.remaining) print(storedTimeFindingLine(finding));
        for (const line of storedTimeRepairGuidance(result.remaining, dependencies.standalone)) print(line);
        if ((await upgradeAllowedAt(databasePath, createStorageRiskClassifier())) === null)
          print(CLI_TEXT.repairLocation[language](databasePath));
      }
    } else if (command === "redact") {
      if (parsed.positionals.length > 0 || (parsed.flags.has("--apply") && parsed.flags.has("--dry-run"))) {
        fail(CLI_TEXT.redactForms[language](commandText("db:redact")));
      }
      const apply = parsed.flags.has("--apply");
      const one = (name: string): string | undefined => {
        const given = parsed.values.get(name) ?? [];
        if (given.length > 1) fail(CLI_TEXT.givenOnce[language](name));
        return given[0];
      };
      const [projectId, sessionId, completedBefore] = [one("--project"), one("--session"), one("--before")];
      const fields = parsed.values.get("--field") ?? [];
      const all = parsed.flags.has("--all");
      const scoped =
        all || [projectId, sessionId, completedBefore].some((value) => value !== undefined) || fields.length > 0;
      const cleanup = parsed.flags.has("--private-blocks");
      if (scoped && !cleanup) fail(CLI_TEXT.scopeNeedsCleanup[language]());
      // The scope is the authorisation: without one the command reads no block.
      if (cleanup && !scoped) {
        fail(CLI_TEXT.cleanupNeedsScope[language]());
      }
      const scope: PrivateBlockCleanupScope | undefined = cleanup
        ? {
            ...(all ? { all } : {}),
            ...(projectId !== undefined ? { projectId } : {}),
            ...(sessionId !== undefined ? { sessionId } : {}),
            ...(completedBefore !== undefined ? { completedBefore } : {}),
            ...(fields.length > 0 ? { fields } : {}),
          }
        : undefined;
      const result = runRedaction(apply, scope);
      if (scope) {
        // Where the blocks are and how many, never what they hold.
        for (const entry of result.privateBlocks ?? []) {
          const { sessionId: owner, recordId, field, blocks, rows } = entry;
          print(CLI_TEXT.blockEntry[language](owner ?? undefined, recordId ?? "", field, blocks, rows));
        }
        const total = (result.privateBlocks ?? []).reduce((sum, entry) => sum + entry.blocks, 0);
        print(apply ? CLI_TEXT.blocksMasked[language](total) : CLI_TEXT.blocksPreview[language](total));
      }
      const counts = Object.entries(result.redactions.byKind)
        .filter((entry): entry is [string, number] => typeof entry[1] === "number")
        .map(([kind, count]) => `${kind} ${count}`);
      print(CLI_TEXT.redactionSummary[language](apply, result.affectedSessions, counts));
      for (const line of redactionListLines(result, apply, language)) print(line);
      if (scope && namesSummaryWithoutRows(scope)) {
        print(CLI_TEXT.olderItemsKept[language]());
      }
      if (result.fileRewritten === true) {
        print(CLI_TEXT.fileRewritten[language]());
      } else if (result.fileRewritten === false) {
        print(CLI_TEXT.fileNotRewritten[language](commandText("db:maintain")));
      }
      if (apply && result.backupFileName) {
        print(CLI_TEXT.cleanupBackup[language](result.backupFileName));
      }
    } else if (command === "backup") {
      if (parsed.positionals.length > 0) {
        fail(CLI_TEXT.unexpected[language](commandText("db:backup"), String(parsed.positionals[0])));
      }
      const result = runWithStore((store) => store.createBackup());
      if (result.outcome !== "database_backups") {
        fail(result.reason);
      }
      print(CLI_TEXT.backedUp[language](result.created.fileName, result.keep, result.automaticKeep));
    } else if (command === "backups") {
      const deleteValues = parsed.values.get("--delete") ?? [];
      // Only the backup folder is read or changed, so this works while the database itself cannot be opened for writing
      // (an unfinished change beside it), when the list is what a restore needs.
      if (deleteValues.length === 0 && parsed.positionals.length === 0) {
        const result = listBackups();
        printBackupList(result.backups, result.keep, result.automaticKeep, print, language);
      } else if (deleteValues.length === 1 && parsed.positionals.length === 0 && deleteValues[0]) {
        const fileName = deleteValues[0];
        const list = listBackups();
        const backup = list.backups.find((entry) => entry.fileName === fileName);
        if (!backup) {
          fail(CLI_TEXT.backupNotFound[language]());
        }
        const isLastBackup = list.backups.length === 1;
        if (!(await confirmDeleteBackup(backup, isLastBackup))) {
          print(CLI_TEXT.deletionCancelled[language]());
        } else {
          const result = deleteDatabaseBackup(backupLocation.databasePath, fileName, backupLocation.backup);
          if (result.outcome === "backup_deleted") {
            const kind = CLI_TEXT.backupKind[language](result.deleted.kind);
            print(CLI_TEXT.deleted[language](result.deleted.fileName, kind));
            printBackupList(result.backups, result.keep, result.automaticKeep, print, language);
          } else if (result.outcome === "backup_not_found") {
            fail(CLI_TEXT.backupNotFound[language]());
          } else if (result.outcome === "invalid_backup_file_name") {
            fail(CLI_TEXT.invalidBackupName[language]());
          } else {
            fail(result.reason);
          }
        }
      } else {
        fail(CLI_TEXT.backupForms[language](commandText("db:backups")));
      }
    } else if (command === "export") {
      const projectValues = parsed.values.get("--project") ?? [];
      const outputValues = parsed.values.get("--out") ?? [];
      const portable = parsed.flags.has("--all") || projectValues.length > 0 || outputValues.length > 0;
      if (portable) {
        if (parsed.positionals.length > 0) fail(CLI_TEXT.unknownArgument[language](String(parsed.positionals[0])));
        if (parsed.flags.has("--all") && projectValues.length > 0) fail(CLI_TEXT.allWithProject[language]());
        if (outputValues.length > 1) fail(CLI_TEXT.givenOnce[language]("--out"));
        const output = outputValues[0] ? fromInvocation(outputValues[0]) : undefined;
        const result = runWithStore((store) =>
          writePortableExport(store, projectValues, output, invocationDirectory, language),
        );
        print(CLI_TEXT.exportedJson[language](result.target, (result.bytes / 1024 / 1024).toFixed(1)));
        if (result.unreadableCells > 0) print(CLI_TEXT.exportedUnreadable[language](result.unreadableCells));
      } else {
        if (parsed.positionals.length === 0) fail(CLI_TEXT.exportPathRequired[language]());
        if (parsed.positionals.length > 1) fail(CLI_TEXT.unknownArgument[language](String(parsed.positionals[1])));
        const target = fromInvocation(parsed.positionals[0] ?? "");
        const { bytes } = runWithStore((store) => store.exportTo(target));
        print(CLI_TEXT.exportedDatabase[language](target, (bytes / 1024 / 1024).toFixed(1)));
      }
    } else if (command === "import") {
      if (parsed.positionals.length > 1) fail(CLI_TEXT.unknownArgument[language](String(parsed.positionals[1])));
      const choices = importChoices(parsed.values, language);
      const dryRun = parsed.flags.has("--dry-run");
      const source = parsed.positionals[0] ? fromInvocation(parsed.positionals[0]) : undefined;
      if (!source) {
        fail(CLI_TEXT.importFileRequired[language]());
      }
      const directory = createTransferDirectory(transferRoot(databasePath), "import");
      try {
        let validatedInput = readPortableImport(source, directory, language);
        try {
          const withOptions = (options: Omit<ProjectDataImportInput, "bundle">): ValidatedProjectDataImport => {
            try {
              return validatedInput.withOptions(options);
            } catch (error) {
              if (!(error instanceof ProjectDataTransferError)) throw error;
              fail(error.describe(language));
            }
          };
          validatedInput = withOptions(importOptions(choices, validatedInput.input.bundle, language));
          let preview = runWithStore((store) => store.previewProjectDataImport(validatedInput));
          const canAskForLocations =
            Boolean(dependencies.chooseImportProjectLocation) || (process.stdin.isTTY && process.stdout.isTTY);
          if (!dryRun && canAskForLocations) {
            for (const project of preview.selectedProjects) {
              if (hasImportLocation(project)) continue;
              const selectedRoot = (await chooseImportProjectLocation(project)).trim();
              if (!selectedRoot) continue;
              if (!isLocalProjectFolder(selectedRoot)) {
                print(CLI_TEXT.locationSkipped[language](project.name));
                continue;
              }
              const { bundle: _bundle, ...current } = validatedInput.input;
              const remapsBySource = new Map((current.remap ?? []).map((mapping) => [mapping.from, mapping]));
              const from = importRootToMove(project);
              remapsBySource.set(from, { from, to: selectedRoot });
              validatedInput = withOptions({ ...current, remap: [...remapsBySource.values()] });
              preview = runWithStore((store) => store.previewProjectDataImport(validatedInput));
            }
          }
          printImportPreview(preview, print, language);
          logDifferences(preview, choices.differences, print, language);
          if (dryRun) {
            print(CLI_TEXT.previewOnly[language]());
          } else if (await confirmImport()) {
            validatedInput = withOptions(chosenOptions(validatedInput.input, preview, choices.differences));
            const result = runWithStore((store) => store.importProjectData(validatedInput));
            printImportResult(result, print, language);
          } else {
            print(CLI_TEXT.importCancelled[language]());
          }
        } finally {
          // Every copy made with withOptions shares one spill file, so disposing the last one closes it.
          validatedInput.dispose();
        }
      } finally {
        removeTransferDirectory(directory);
      }
    } else if (command === "restore") {
      if (parsed.positionals.length > 1) fail(CLI_TEXT.unknownArgument[language](String(parsed.positionals[1])));
      const remap: RestorePathRemap[] = (parsed.values.get("--remap-root") ?? []).map((value) =>
        parseRemap(value, language),
      );
      const source = parsed.positionals[0] ? fromInvocation(parsed.positionals[0]) : undefined;
      if (!source) {
        fail(CLI_TEXT.restoreFileRequired[language]());
      }
      const allowedAt = await upgradeAllowedAt(databasePath, createStorageRiskClassifier());
      const result = restoreHere({ source, remap, upgradeAllowedAt: allowedAt }, language);
      if (result.safetyBackup) {
        print(CLI_TEXT.safetyBackup[language](result.safetyBackup));
      }
      if (result.previousKeptAs) {
        print(
          isSideFileName(result.previousKeptAs)
            ? CLI_TEXT.sideFilesRenamed[language](result.previousKeptAs)
            : CLI_TEXT.previousRenamed[language](result.previousKeptAs),
        );
      }
      printRestored(result, print, language);
      if (remap.length) {
        print(CLI_TEXT.remapped[language](result.remapped.projects, result.remapped.handoffSnapshots));
      }
      // Applies newer migrations now, before the server or an Agent opens it; their sweep rebuilds the indexes.
      runWithStore(() => {});
      print(CLI_TEXT.restoreDone[language]());
    } else if (command) {
      printError(`${errorLine(CLI_TEXT.unknownCommand[language](command))}\n\n${usage}`);
      return 1;
    } else {
      print(usage);
      return 0;
    }
    return 0;
  } catch (error) {
    const message = describeError(error, language);
    let diagnosis: string[] = [];
    if ((command === "maintain" || command === "redact") && isDatabaseInUseError(error)) {
      try {
        diagnosis = await diagnoseDatabaseInUse(repositoryRoot, { language, ...dependencies.busyDiagnosis });
      } catch {
        // The diagnosis is advisory; never hide the original error.
      }
    }
    printError(`${errorLine(message)}${diagnosis.length > 0 ? `\n${diagnosis.join("\n")}` : ""}\n\n${usage}`);
    return 1;
  }
}

/** What `cli.ts` runs: the database commands as a process, with their exit code. */
export async function runDatabaseProcess(): Promise<void> {
  process.exitCode = await runDatabaseCli();
}
