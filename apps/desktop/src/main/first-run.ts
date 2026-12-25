import { randomUUID } from "node:crypto";
import { lstatSync } from "node:fs";
import { homedir } from "node:os";
import { dialog } from "electron";
import { claudeLocation, findCheckoutRegistrations } from "@work-intelligence/agent-setup";
import type { DisplayLanguage } from "../../../../plugins/work-intelligence/scripts/display-language.mjs";
import { leftoversWithoutDatabase } from "@work-intelligence/shared/database-path";
import type { UpgradeStop } from "@work-intelligence/schema";
import {
  buildSetupState,
  canCreateNewDatabase,
  chosenPathProblem,
  allowMigrationFor,
  collectDbCandidates,
  needsStorageConsent,
  storageBlocksUse,
  missingParentDirectories,
  previewToCandidate,
  removeEmptyDirectories,
  resolveDbSource,
  runSetupStart,
  settleVerdict,
  shellMessages,
  type BackendSupervisor,
  type CandidatePreview,
  type DatabasePreviewResult,
  type DbProbeResult,
  type DbSourceDecision,
  type DbSourceGroup,
  type EnvironmentSource,
  type LegacyServiceDetection,
  type SetupActionResult,
  type SetupPhase,
  type SetupSourceInput,
  type SetupState,
  formatMessage,
  setupMessages,
} from "@work-intelligence/desktop-core";
import type { BackendController, StartOverride } from "./backend.js";
import type { CopyRunner } from "./local-copy.js";
import type { LegacyGuard } from "./legacy.js";
import { displayLanguageOf } from "./language.js";
import type { Logger } from "./log.js";
import type { StorageRiskService } from "./storage-risk.js";
import type { RepairWindow } from "./repair-window.js";
import { applyLoginItem, commitSettings, defaultSettings } from "./settings.js";
import type { ShellState } from "./state.js";
import { undoUnfinishedChange, walBytes } from "./unfinished-change.js";

export interface FirstRun {
  begin(): Promise<void>;
  snapshot(): SetupState;
  useDefaults(launchAtLogin: boolean, startAnyway: boolean): Promise<SetupActionResult>;
  useSource(input: {
    readonly sourceId: string;
    readonly launchAtLogin: boolean;
    readonly allowMigration?: boolean;
    readonly acknowledgeStorageRisk?: boolean;
    readonly startAnyway?: boolean;
  }): Promise<SetupActionResult>;
  chooseFile(): Promise<SetupActionResult>;
  copyToLocal(sourceId: string, launchAtLogin: boolean): Promise<SetupActionResult>;
  /** 「撤銷沒有完成的變更後重新檢查」 on a found database (#677). */
  undoUnfinishedChange(sourceId: string): Promise<SetupActionResult>;
  later(): void;
  readonly detectionMs: number | undefined;
}

export interface FirstRunOptions {
  readonly state: ShellState;
  readonly supervisor: BackendSupervisor;
  readonly backend: BackendController;
  readonly legacy: LegacyGuard;
  readonly window: RepairWindow;
  readonly log: Logger;
  readonly prepareRuntime: () => Promise<unknown>;
  readonly onStarted: () => void;
  readonly environment: NodeJS.ProcessEnv;
  readonly storage: StorageRiskService;
  readonly copyRunner: CopyRunner;
  readonly defaultPort?: number;
}

interface SourceEntry {
  readonly input: SetupSourceInput;
  readonly path: string;
  readonly preview: CandidatePreview;
}

const MAX_PROJECT_NAMES = 5;

/** No database file and nothing left at its name (`leftoversWithoutDatabase`), where a new database would take over. */
function nothingExistsAt(path: string): boolean {
  try {
    lstatSync(path);
    return false;
  } catch (error) {
    return (error as { code?: unknown } | null)?.code === "ENOENT" && !leftoversWithoutDatabase(path);
  }
}

function probeResultFrom(result: DatabasePreviewResult | undefined): DbProbeResult {
  if (!result) return { status: "unreadable", detail: "not previewed" };
  if (result.outcome === "failed") return { status: "unreadable", detail: result.code };
  const { preflight } = result;
  return {
    status: preflight.status,
    ...(preflight.identity ? { identity: preflight.identity } : {}),
    ...(preflight.schemaVersion === undefined ? {} : { schemaVersion: preflight.schemaVersion }),
    ...(preflight.projectCount === undefined ? {} : { projectCount: preflight.projectCount }),
  };
}

function projectNamesFrom(result: DatabasePreviewResult | undefined): readonly string[] {
  if (!result || result.outcome !== "checked") return [];
  return (result.preflight.projectNames ?? []).slice(0, MAX_PROJECT_NAMES);
}

function legacySources(detection: LegacyServiceDetection): EnvironmentSource[] {
  if (detection.kind !== "found" || !detection.databasePath) return [];
  return [
    {
      label: detection.definitionPath,
      environment: { WORK_INTELLIGENCE_DB: detection.databasePath },
      resolutionBase: detection.repositoryRoot ?? homedir(),
      managedByCurrentUser: true,
    },
  ];
}

function agentSources(language: DisplayLanguage, log: Logger): EnvironmentSource[] {
  try {
    return findCheckoutRegistrations({
      homeDirectory: homedir(),
      ...claudeLocation(process.env),
      repositoryRoot: homedir(),
      language,
    })
      .filter((entry) => entry.kind === "mcp" && entry.effectiveDatabase)
      .map((entry) => ({
        label: entry.location,
        environment: { WORK_INTELLIGENCE_DB: entry.effectiveDatabase },
        resolutionBase: entry.repositoryRoot ?? homedir(),
        managedByCurrentUser: true,
      }));
  } catch (error) {
    log(`[shell] first-run: Agent registrations unreadable: ${error instanceof Error ? error.name : "unknown"}`);
    return [];
  }
}

export function createFirstRun(options: FirstRunOptions): FirstRun {
  const { state, supervisor, backend, legacy, window, log } = options;
  const defaults = defaultSettings(false, options.defaultPort);
  let phase: SetupPhase = "detecting";
  let decision: DbSourceDecision | null = null;
  let sources: SourceEntry[] = [];
  let chosen = false;
  let errorCode: string | undefined;
  let errorUpgrade: UpgradeStop | undefined;
  /** The last browsed file when it was refused; why is worded at each read, in the language of that moment. */
  let refusedPath: string | undefined;
  let busy = false;
  let detection: Promise<void> | undefined;
  let detectionMs: number | undefined;

  function entryFor(group: DbSourceGroup, result: DatabasePreviewResult | undefined): SourceEntry {
    const preview = result ? previewToCandidate(result) : { status: "unreadable" as const, needsMigration: false };
    const canUse = preview.status === "ok" && preview.identity !== undefined;
    return {
      path: group.absolutePath,
      preview,
      input: {
        id: randomUUID(),
        group,
        projectNames: projectNamesFrom(result),
        canUse,
        needsMigration: canUse && preview.needsMigration,
        ...(preview.errorCode ? { errorCode: preview.errorCode } : {}),
        ...(preview.status === "needs-recovery"
          ? { unfinishedChange: settleVerdict(group.storageRisk?.risk, walBytes(group.absolutePath)) }
          : {}),
      },
    };
  }

  async function detect(): Promise<void> {
    const started = Date.now();
    // The three reads do not depend on each other; the runtime is needed only by the preview child.
    const [found, agents] = await Promise.all([
      legacy.refresh(),
      Promise.resolve().then(() => agentSources(displayLanguageOf(state.locale), log)),
      options.prepareRuntime(),
    ]);
    const candidates = collectDbCandidates({
      platform: process.platform,
      environment: options.environment,
      home: homedir(),
      serviceDefinitions: legacySources(found),
      agentMcpConfigs: agents,
    });
    const distinct = [
      ...new Set(candidates.filter((entry) => !entry.invalidReason).map((entry) => entry.absolutePath)),
    ];
    const previews = new Map<string, DatabasePreviewResult>();
    try {
      const results = await supervisor.previewMany(distinct);
      distinct.forEach((path, index) => {
        const result = results[index];
        if (result) previews.set(path, result);
      });
    } catch (error) {
      log(`[shell] first-run preview failed: ${error instanceof Error ? error.message : "unknown error"}`);
    }
    const resolution = await resolveDbSource({
      candidates,
      platform: process.platform,
      probe: async (path) => probeResultFrom(previews.get(path)),
      classifyStorage: (path) => options.storage.classify(path),
    });
    decision = resolution.decision;
    // A database that is not there is not something to choose; the defaults button covers a new one.
    sources = resolution.groups
      .filter((group) => group.probeStatus !== "missing")
      .map((group) => entryFor(group, previews.get(group.absolutePath)));
    phase = "ready";
    detectionMs = Date.now() - started;
    log(
      `[shell] first-run detection ${decision.kind} sources=${sources.length} previews=${distinct.length} (${detectionMs} ms)`,
    );
    state.touch();
  }

  function begin(): Promise<void> {
    detection ??= detect().catch((error: unknown) => {
      log(`[shell] first-run detection failed: ${error instanceof Error ? error.message : "unknown error"}`);
      decision = null;
      sources = [];
      phase = "ready";
      state.touch();
    });
    return detection;
  }

  function snapshot(): SetupState {
    const pathProblem =
      refusedPath === undefined ? undefined : chosenPathProblem(refusedPath, process.platform, state.locale);
    return buildSetupState({
      locale: state.locale,
      platform: process.platform,
      homeDirectory: homedir(),
      phase,
      decision,
      sources: sources.map((entry) => entry.input),
      defaults: {
        databasePath: defaults.desired.databasePath,
        port: defaults.desired.port,
        backupDirectory: defaults.desired.backupDirectory,
        launchAtLogin: defaults.desired.launchAtLogin,
      },
      legacy: legacy.latest(),
      ...(errorCode ? { errorCode } : {}),
      ...(errorUpgrade ? { errorUpgrade } : {}),
      ...(pathProblem ? { pathProblem } : {}),
      busy,
      chosen,
    });
  }

  /**
   * A found database with its location judged now (#666): the detection runs once per session, so its verdict may be
   * old. The new verdict replaces the old one in the source, so the page's note and its 「複製到本機」 button say what this
   * decision said.
   */
  async function judgedNow(source: SourceEntry): Promise<SourceEntry> {
    const storageRisk = await options.storage.classify(source.path);
    const judged = { ...source, input: { ...source.input, group: { ...source.input.group, storageRisk } } };
    sources = sources.map((entry) => (entry === source ? judged : entry));
    state.touch();
    return judged;
  }

  /** Back to UNCONFIGURED with nothing committed; the page shows `reason`. */
  function failSetup(): void {
    state.settings = null;
    state.setOwner("UNCONFIGURED");
    phase = "ready";
  }

  async function startWith(
    databasePath: string,
    override: StartOverride | undefined,
    launchAtLogin: boolean,
    startAnyway: boolean,
    createNew = false,
  ): Promise<SetupActionResult> {
    if (busy || !state.needsSetup) return { ok: false, reason: "busy" };
    busy = true;
    try {
      return await startLocked(databasePath, override, launchAtLogin, startAnyway, createNew);
    } finally {
      busy = false;
      state.touch();
    }
  }

  /** The start itself, for a caller that already holds `busy` (a start, or the copy whose last step is a start). */
  async function startLocked(
    databasePath: string,
    override: StartOverride | undefined,
    launchAtLogin: boolean,
    startAnyway: boolean,
    createNew = false,
  ): Promise<SetupActionResult> {
    phase = "starting";
    errorCode = undefined;
    errorUpgrade = undefined;
    state.touch();
    const result = await runSetupStart(
      { databasePath, override, createNew, startAnyway },
      {
        nothingExistsAt,
        legacyBlocks: (path) => legacy.blocks(path),
        allowLegacy: (path) => legacy.allow(path),
        prepareRuntime: () => options.prepareRuntime(),
        missingParentDirectories,
        createDatabase: (path) => supervisor.createDatabase(path),
        removeEmptyDirectories,
        stageSettings: (path) => {
          const base = defaultSettings(launchAtLogin, options.defaultPort);
          state.settings = { ...base, desired: { ...base.desired, databasePath: path } };
        },
        createdOverride: (path, identity): StartOverride => ({
          databasePath: path,
          expectedIdentity: identity,
          allowSchemaMigration: false,
        }),
        start: (chosen) => backend.start("takeover", chosen as StartOverride | undefined),
        commit: () => commitSettings(state),
        log,
      },
    );
    if (result.kind === "started") {
      try {
        applyLoginItem(state);
      } catch (error) {
        log(`[shell] first-run login item not applied: ${error instanceof Error ? error.name : "unknown"}`);
      }
      phase = "done";
      options.onStarted();
      return { ok: true, state: snapshot() };
    }
    // Nothing is committed: no settings file, and the owner goes back to UNCONFIGURED, not NEEDS_REPAIR.
    failSetup();
    if (result.kind === "busy") return { ok: false, reason: "busy", state: snapshot() };
    if (result.kind === "held-back") return { ok: false, reason: "legacy-service", state: snapshot() };
    errorCode = result.errorCode;
    errorUpgrade = result.upgrade;
    return { ok: false, reason: "failed", errorCode: result.errorCode, upgrade: result.upgrade, state: snapshot() };
  }

  return {
    begin,
    snapshot,
    get detectionMs() {
      return detectionMs;
    },
    useDefaults: async (launchAtLogin, startAnyway) => {
      // Not before the detection is done: the user has to see what was found before a new database is created.
      if (!canCreateNewDatabase(phase)) return { ok: false, reason: "busy", state: snapshot() };
      return startWith(defaults.desired.databasePath, undefined, launchAtLogin, startAnyway, true);
    },
    useSource: async ({ sourceId, launchAtLogin, allowMigration, acknowledgeStorageRisk, startAnyway }) => {
      const source = sources.find((found) => found.input.id === sourceId);
      if (!source?.input.canUse || !source.preview.identity) return { ok: false, reason: "invalid" };
      const { identity } = source.preview;
      const entry = await judgedNow(source);
      if (entry.input.needsMigration && allowMigration !== true) return { ok: false, reason: "invalid" };
      // DT-08, enforced here and not only by the page: refused storage, an update the storage forbids, and a risky
      // source without the ticked consent never start.
      const risk = entry.input.group.storageRisk?.risk;
      const chosenByUser = entry.input.group.kinds.includes("explicit-selection");
      if (storageBlocksUse(risk, entry.input.needsMigration)) {
        return { ok: false, reason: "invalid", state: snapshot() };
      }
      if (needsStorageConsent(risk, chosenByUser) && acknowledgeStorageRisk !== true) {
        return { ok: false, reason: "invalid", state: snapshot() };
      }
      return startWith(
        entry.path,
        {
          databasePath: entry.path,
          expectedIdentity: identity,
          allowSchemaMigration: allowMigrationFor(entry.input.needsMigration, risk),
        },
        launchAtLogin,
        startAnyway === true,
      );
    },
    copyToLocal: async (sourceId, launchAtLogin) => {
      const source = sources.find((found) => found.input.id === sourceId);
      if (!source?.input.canUse || !source.preview.identity) return { ok: false, reason: "invalid" };
      const entry = await judgedNow(source);
      // Offered only where the page offers it: refused storage, or an update the storage forbids.
      if (!storageBlocksUse(entry.input.group.storageRisk?.risk, entry.input.needsMigration)) {
        return { ok: false, reason: "invalid", state: snapshot() };
      }
      if (busy || !state.needsSetup) return { ok: false, reason: "busy" };
      busy = true;
      state.touch();
      try {
        // A single failed step is shown by the page: the start's own code, or the copy's message.
        let started: SetupActionResult | undefined;
        const copied = await options.copyRunner(entry.path, async (target, identity, allowSchemaMigration) => {
          started = await startLocked(
            target,
            // The click was the consent to update the copy; where it is was judged right before this call.
            { databasePath: target, expectedIdentity: identity, allowSchemaMigration },
            launchAtLogin,
            false,
          );
          if (started.ok) return { ok: true };
          if (started.reason === "busy") return { ok: false, busy: true };
          if (started.reason === "legacy-service") return { ok: false, code: "LEGACY_SERVICE_ACTIVE" };
          return {
            ok: false,
            code: started.errorCode ?? "REPAIR_REQUIRED",
            ...(started.upgrade ? { upgrade: started.upgrade } : {}),
          };
        });
        if (copied.ok) return started ?? { ok: true, state: snapshot() };
        const left =
          copied.leftCopy === undefined
            ? undefined
            : formatMessage(setupMessages(state.locale).copyLeftBehind, { copy: copied.leftCopy });
        if (copied.reason !== "failed") {
          return { ok: false, reason: copied.reason, ...(left ? { message: left } : {}), state: snapshot() };
        }
        // The start's code is the page's error, with what it says of the original file (it is unchanged); any other
        // failure carries the copy's message.
        if (copied.backend !== undefined) {
          errorCode = copied.backend.code;
          errorUpgrade = copied.backend.upgrade;
          return {
            ok: false,
            reason: "failed",
            errorCode: copied.backend.code,
            ...(copied.backend.upgrade ? { upgrade: copied.backend.upgrade } : {}),
            ...(copied.keptCopy === undefined
              ? left
                ? { message: left }
                : {}
              : { message: formatMessage(setupMessages(state.locale).copyKeptForRepair, { copy: copied.keptCopy }) }),
            state: snapshot(),
          };
        }
        return {
          ok: false,
          reason: "failed",
          errorCode: copied.errorCode,
          message: [setupMessages(state.locale).copyErrors[copied.failure], left].filter(Boolean).join(" "),
          state: snapshot(),
        };
      } finally {
        busy = false;
        state.touch();
      }
    },
    chooseFile: async () => {
      if (busy) return { ok: false, reason: "busy" };
      const owner = window.window();
      if (!owner) return { ok: false, reason: "failed" };
      const picked = await dialog.showOpenDialog(owner, {
        properties: ["openFile"],
        filters: [{ name: "SQLite", extensions: ["sqlite", "sqlite3", "db"] }],
      });
      const file = picked.filePaths[0];
      if (picked.canceled || !file) return { ok: false, reason: "cancelled" };
      // A network share or device path is refused before any preview touches it.
      if (chosenPathProblem(file, process.platform, state.locale)) {
        refusedPath = file;
        log("[shell] first-run refused the chosen database path");
        state.touch();
        return { ok: false, reason: "invalid", state: snapshot() };
      }
      refusedPath = undefined;
      busy = true;
      state.touch();
      try {
        await options.prepareRuntime();
        const [[result], storageRisk] = await Promise.all([
          supervisor.previewMany([file]),
          options.storage.classify(file),
        ]);
        const probe = probeResultFrom(result);
        const group: DbSourceGroup = {
          id: randomUUID(),
          candidates: [],
          kinds: ["explicit-selection"],
          status: probe.status,
          probeStatus: probe.status,
          identity: probe.identity ?? null,
          preview: { schemaVersion: probe.schemaVersion, projectCount: probe.projectCount },
          absolutePath: file,
          storageRisk,
        };
        sources = [...sources.filter((source) => source.path !== file), entryFor(group, result)];
        chosen = true;
        return { ok: true, state: snapshot() };
      } catch (error) {
        log(`[shell] first-run browse failed: ${error instanceof Error ? error.message : "unknown error"}`);
        return { ok: false, reason: "failed" };
      } finally {
        busy = false;
        state.touch();
      }
    },
    undoUnfinishedChange: async (sourceId) => {
      if (busy) return { ok: false, reason: "busy" };
      const source = sources.find((entry) => entry.input.id === sourceId);
      if (!source) return { ok: false, reason: "invalid" };
      busy = true;
      state.touch();
      try {
        await options.prepareRuntime();
        const undone = await undoUnfinishedChange({ state, supervisor, storage: options.storage }, source.path);
        if ("refused" in undone) {
          return {
            ok: false,
            reason: "invalid",
            message: shellMessages(state.locale).candidateUnfinishedChange[undone.refused],
            state: snapshot(),
          };
        }
        // The same checks as any found database follow from what the read under the lock found.
        const probe = probeResultFrom(undone.preview);
        const group: DbSourceGroup = {
          ...source.input.group,
          status: probe.status,
          probeStatus: probe.status,
          identity: probe.identity ?? null,
          preview: { schemaVersion: probe.schemaVersion, projectCount: probe.projectCount },
        };
        sources = sources.map((entry) => (entry === source ? entryFor(group, undone.preview) : entry));
        log("[shell] first-run: the unfinished change beside a found database was undone at the user's request");
        return { ok: true, state: snapshot() };
      } catch (error) {
        log(`[shell] first-run undo failed: ${error instanceof Error ? error.message : "unknown error"}`);
        return { ok: false, reason: "failed" };
      } finally {
        busy = false;
        state.touch();
      }
    },
    later: () => {
      log("[shell] first-run setup postponed");
      window.close();
    },
  };
}
