import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  filesLeftByTransaction,
  agentSetupJournalPath,
  applyAgentSetupTransaction,
  claudeLocation,
  createAgentSetupPlan,
  describeAgentSetupMutations,
  findCheckoutRegistrations,
  inspectAgentHooks,
  inspectAgentRegistrations,
  inspectMovedAgents,
  isPlanCurrent,
  keptUnits,
  projectCodexHooksRunFinalize,
  readClaudePluginEnabled,
  readCodexPluginHooksPresent,
  readAgentSetupJournal,
  recoverAgentSetupJournal,
  targetPath,
  undoAgentSetupOperation,
  type AgentSetupPlan,
  type AgentSetupPlanOptions,
  type AgentSetupTransactionResult,
  type AgentSetupUnit,
  type AgentSetupUnitId,
  type CheckoutRegistration,
} from "@work-intelligence/agent-setup";
import {
  classifyAgentStatus,
  launcherShimPath,
  maskHome,
  probeMcpHandshake,
  readCurrentContractFingerprint,
  readHostObservations,
  SETUP_AGENT_IDS,
  type AgentCardView,
  type AgentRegistrationOwner,
  type AgentsActionResult,
  type AgentsKeptUnit,
  type AgentSelfTestOutcome,
  type AgentsPreview,
  type AgentsResult,
  type AgentsState,
  type OperationCoordinator,
  type SetupAgentId,
} from "@work-intelligence/desktop-core";
import type { DisplayLanguage } from "../../../../plugins/work-intelligence/scripts/display-language.mjs";
import { configDirectory } from "@work-intelligence/shared/database-location";
import { runAgentOperation } from "./agent-operation.js";
import type { DesktopPaths } from "./config.js";
import { displayLanguageOf } from "./language.js";
import type { Logger } from "./log.js";
import type { ShellState } from "./state.js";

export interface AgentsPage {
  snapshot(): AgentsState;
  preview(adopt: boolean, agents?: readonly SetupAgentId[]): Promise<AgentsActionResult>;
  previewRemove(): Promise<AgentsActionResult>;
  apply(previewId: string): Promise<AgentsActionResult>;
  discard(): AgentsActionResult;
  undo(): Promise<AgentsActionResult>;
  selfTest(): Promise<AgentsActionResult>;
  useCheckoutDatabase(agent: SetupAgentId): Promise<AgentsActionResult>;
  recover(): void;
}

export interface AgentsPageOptions {
  readonly state: ShellState;
  readonly coordinator: OperationCoordinator;
  readonly paths: Pick<DesktopPaths, "runtimeRoot">;
  readonly skillSourcePath: string;
  readonly log: Logger;
  readonly offerDatabase: (path: string) => Promise<void>;
}

const SELF_TEST_TIMEOUT_MS = 15_000;

const UNIT_AGENT: Record<AgentSetupUnitId, SetupAgentId> = {
  codexSkill: "codex",
  codexLegacySkill: "codex",
  claudeSkill: "claude-code",
  codex: "codex",
  "claude-code": "claude-code",
};

export function commitAgentPlan(plan: AgentSetupPlan, journalPath: string): AgentSetupTransactionResult {
  return applyAgentSetupTransaction(plan, { journalPath });
}

function ownerOf(source: string | undefined): AgentRegistrationOwner {
  if (!source) return "none";
  return (
    (["desktop-managed", "manual", "plugin", "mcpb", "unknown"] as const).find((entry) => entry === source) ?? "unknown"
  );
}

export function createAgentsPage(options: AgentsPageOptions): AgentsPage {
  const { state, log } = options;
  const platform = process.platform;
  const home = homedir();
  /** Every read and write of this page takes Claude Code's folder from here. */
  const claude = claudeLocation(process.env);
  const claudeFolder = claude.claudeConfigDirectory ?? join(home, ".claude");
  const shimPath = launcherShimPath(options.paths.runtimeRoot, platform);
  const journalPath = agentSetupJournalPath(home);
  /** The preview waiting for the user, in the language its words were made in. */
  let pending: {
    readonly language: DisplayLanguage;
    readonly plan: AgentSetupPlan;
    /** The plan's options read again, to plan once more right before writing. */
    readonly options: () => AgentSetupPlanOptions;
    readonly view: AgentsPreview;
  } | null = null;
  let result: AgentsResult | null = null;
  let selfTest: AgentsState["selfTest"] = { outcome: "not-run" };
  let busy = false;

  const show = (text: string): string => maskHome(text, home, platform);
  const launcherReady = (): boolean => existsSync(shimPath) && existsSync(options.skillSourcePath);

  function checkoutRegistrations(): CheckoutRegistration[] {
    try {
      const appDatabase = state.databasePath();
      return findCheckoutRegistrations(
        {
          homeDirectory: home,
          ...claude,
          repositoryRoot: home,
          platform,
          language: displayLanguageOf(state.locale),
        },
        appDatabase ? { appDatabase } : {},
      );
    } catch {
      return [];
    }
  }

  function planOptions(
    adopt: boolean,
    registrations: readonly CheckoutRegistration[],
    selected?: readonly SetupAgentId[],
  ): AgentSetupPlanOptions {
    const databasePath = state.databasePath();
    const roots = [
      ...new Set(
        registrations
          .filter((entry) => !entry.owned && entry.recognised && entry.repositoryRoot)
          .map((entry) => entry.repositoryRoot as string),
      ),
    ];
    return {
      homeDirectory: home,
      ...claude,
      repositoryRoot: roots[0] ?? home,
      language: displayLanguageOf(state.locale),
      target: { kind: "launcher", shimPath, skillSourcePath: options.skillSourcePath },
      platform,
      ...(selected ? { agents: selected } : {}),
      ...(databasePath ? { appDatabasePath: databasePath } : {}),
      // Only entries on the App's own database are taken over: one Agent must not end up writing to two databases.
      ...(adopt && databasePath ? { adopt: { repositoryRoots: roots } } : {}),
    };
  }

  const keptViews = (units: readonly AgentSetupUnit[]): AgentsKeptUnit[] =>
    units.map((unit) => ({ label: unit.label, reasons: unit.conflicts.map(show) }));

  /**
   * The Agents setup has written something for here and would now leave something of alone, with the names of those
   * units. A unit left only for the user's hand-written entry is theirs to keep, not a conflict. It is planned again for
   * every snapshot, so nothing about it is stored; an Agent never set up is not one, whatever its files hold.
   */
  function agentsWithKeptUnits(
    registrations: readonly CheckoutRegistration[],
  ): ReadonlyMap<SetupAgentId, readonly string[]> {
    if (!launcherReady()) return new Map();
    try {
      const plan = createAgentSetupPlan(planOptions(false, registrations), "install");
      // A batch conflict (a missing shipped skill, an unreadable record) says nothing about one Agent's units.
      if (plan.conflicts.length > 0) return new Map();
      const configured = new Set(plan.units.filter((unit) => unit.recorded).map((unit) => UNIT_AGENT[unit.id]));
      const kept = new Map<SetupAgentId, string[]>();
      for (const unit of keptUnits(plan)) {
        const agent = UNIT_AGENT[unit.id];
        if (unit.keptForHandWritten || !configured.has(agent)) continue;
        kept.set(agent, [...(kept.get(agent) ?? []), unit.label]);
      }
      return kept;
    } catch {
      return new Map();
    }
  }

  function otherDatabaseOf(entries: readonly CheckoutRegistration[]): CheckoutRegistration | undefined {
    const other = entries.filter((entry) => entry.sameAsAppDatabase === false && entry.effectiveDatabase);
    return other.find((entry) => entry.kind === "mcp") ?? other[0];
  }

  function agentFolder(id: SetupAgentId): string {
    return id === "codex" ? process.env.CODEX_HOME?.trim() || join(home, ".codex") : claudeFolder;
  }

  function isDetected(id: SetupAgentId): boolean {
    return (
      existsSync(agentFolder(id)) ||
      (id === "claude-code" && existsSync(targetPath("claudeMcp", { homeDirectory: home, ...claude })))
    );
  }

  function pluginBringsHooks(id: SetupAgentId): boolean {
    const folder =
      id === "codex"
        ? process.env.CODEX_HOME?.trim() || join(home, ".codex")
        : process.env.CLAUDE_CONFIG_DIR?.trim() || join(home, ".claude");
    return id === "codex" ? readCodexPluginHooksPresent(folder) : readClaudePluginEnabled(folder);
  }

  function cards(): AgentCardView[] {
    const inspection = (() => {
      try {
        return inspectAgentRegistrations({ homeDirectory: home, ...claude, repositoryRoot: home, platform });
      } catch {
        return { registrations: [], duplicates: [], unreadable: [] };
      }
    })();
    const checkout = checkoutRegistrations();
    const keptAgents = agentsWithKeptUnits(checkout);
    const hookStates = (() => {
      try {
        return inspectAgentHooks({ homeDirectory: home, ...claude, repositoryRoot: home, platform, shimPath });
      } catch {
        return undefined;
      }
    })();
    const moved = (() => {
      try {
        const language = displayLanguageOf(state.locale);
        return inspectMovedAgents({ homeDirectory: home, ...claude, repositoryRoot: home, platform, language });
      } catch {
        return {};
      }
    })();
    const observations = readHostObservations(configDirectory());
    const currentContractFingerprint = readCurrentContractFingerprint(options.paths.runtimeRoot);
    return SETUP_AGENT_IDS.map((id: SetupAgentId): AgentCardView => {
      const mcp = inspection.registrations.find((entry) => entry.agent === id && entry.kind === "mcp");
      const hook = inspection.registrations.find((entry) => entry.agent === id && entry.kind === "hook");
      const hookInstallation = hookStates?.[id];
      const handWritten = checkout.filter((entry) => entry.agent === id && !entry.owned);
      const firstRoot = handWritten.find((entry) => entry.repositoryRoot)?.repositoryRoot;
      const notRecognised = handWritten.find((entry) => !entry.recognised);
      const other = otherDatabaseOf(handWritten);
      const kept = keptAgents.get(id);
      const movedNotice = id in moved ? moved[id as keyof typeof moved] : undefined;
      const status = classifyAgentStatus({
        source: mcp?.source ?? "unknown",
        configWritten: mcp !== undefined,
        configMatches: mcp?.source === "desktop-managed",
        conflict: kept !== undefined || inspection.duplicates.some((entry) => entry.agent === id),
        hookTrust: "not-applicable",
        runtime: launcherReady() ? "compatible" : "unknown",
        selfTest: selfTest.outcome,
        ...(observations[id] ? { observation: { contractFingerprint: observations[id].contractFingerprint } } : {}),
        ...(currentContractFingerprint ? { currentContractFingerprint } : {}),
      });
      return {
        id,
        state: status.state,
        nextStep: status.nextStep,
        mcp: ownerOf(mcp?.source),
        hooks: ownerOf(hook?.source),
        ...(handWritten.some((entry) => entry.duplicateOfLauncher) ? { duplicateOldHook: true as const } : {}),
        ...(id === "codex" &&
        hookInstallation?.state === "installed" &&
        projectCodexHooksRunFinalize([
          ...new Set(handWritten.flatMap((entry) => (entry.repositoryRoot ? [entry.repositoryRoot] : []))),
        ])
          ? { projectHooksNote: true as const }
          : {}),
        ...(hookInstallation ? { hookState: hookInstallation.state, hookSource: hookInstallation.source } : {}),
        // A global hook next to the plugin's own hooks would run the reminder twice.
        ...(hookInstallation?.state === "installed" &&
        (hookInstallation.source === "app" || hookInstallation.source === "checkout") &&
        pluginBringsHooks(id)
          ? { pluginHooksDuplicate: true as const }
          : {}),
        ...(movedNotice ? { movedNotice: show(movedNotice) } : {}),
        ...(firstRoot ? { checkoutDisplay: show(firstRoot) } : {}),
        detected: isDetected(id),
        ...(id === "claude-code"
          ? {
              claudeFolder: {
                display: show(claudeFolder),
                fromEnvironment: claude.claudeConfigDirectory !== undefined,
              },
            }
          : {}),
        checkoutMissing: handWritten.some((entry) => entry.repositoryRoot !== undefined && !entry.rootExists),
        adoptable:
          state.databasePath() !== null && handWritten.length > 0 && notRecognised === undefined && other === undefined,
        ...(notRecognised?.reason ? { notAdoptableReason: notRecognised.reason } : {}),
        ...(kept ? { keptUnits: kept } : {}),
        ...(other?.effectiveDatabase
          ? {
              otherDatabase: {
                display: show(other.effectiveDatabase),
                fromCheckoutDefault: other.kind === "hook" && other.databaseFromCheckoutDefault === true,
              },
            }
          : {}),
      };
    });
  }

  function previewOf(plan: AgentSetupPlan, mode: AgentsPreview["mode"], adopt: boolean): AgentsPreview {
    return {
      id: randomUUID(),
      mode,
      adopt,
      files: describeAgentSetupMutations(plan).map((file) => ({
        display: show(file.path),
        label: file.label,
        change: file.change,
        tooLarge: file.tooLarge,
        hunks: file.hunks.map((hunk) => ({
          oldStart: hunk.oldStart,
          newStart: hunk.newStart,
          lines: hunk.lines.map((line) => ({ type: line.type, text: show(line.text) })),
        })),
      })),
      actions: plan.actions.map(show),
      ...(plan.notes.length ? { notes: plan.notes.map(show) } : {}),
      conflicts: plan.conflicts.map(show),
      kept: keptViews(keptUnits(plan)),
    };
  }

  function undoAvailable(): boolean {
    const read = readAgentSetupJournal(journalPath);
    return read.status === "found" && read.journal.state === "committed";
  }

  function snapshot(): AgentsState {
    // A preview in another language is dropped rather than made again: the files may have changed since it was agreed to.
    if (!busy && pending && pending.language !== displayLanguageOf(state.locale)) pending = null;
    return {
      locale: state.locale,
      launcherReady: launcherReady(),
      cards: cards(),
      selfTest,
      preview: pending?.view ?? null,
      undoAvailable: (() => {
        try {
          return undoAvailable();
        } catch {
          return false;
        }
      })(),
      result,
      busy,
    };
  }

  async function exclusive(task: () => Promise<AgentsActionResult> | AgentsActionResult): Promise<AgentsActionResult> {
    if (busy) return { ok: false, reason: "busy" };
    busy = true;
    try {
      return await task();
    } catch (error) {
      log(`[shell] agent setup failed: ${error instanceof Error ? error.name : "unknown error"}`);
      return { ok: false, reason: "failed", state: snapshot() };
    } finally {
      busy = false;
    }
  }

  return {
    snapshot,
    recover: () => {
      try {
        const recovery = recoverAgentSetupJournal(journalPath, { homeDirectory: home });
        if (recovery.status !== "none" && recovery.status !== "already-final") {
          log(`[shell] agent setup journal recovery: ${recovery.status}`);
        }
      } catch (error) {
        log(`[shell] agent setup journal recovery failed: ${error instanceof Error ? error.name : "unknown error"}`);
      }
    },
    preview: (adopt, selected) =>
      exclusive(() => {
        if (!launcherReady())
          return { ok: false, reason: "failed", errorCode: "LAUNCHER_NOT_READY", state: snapshot() };
        const language = displayLanguageOf(state.locale);
        const current = () => planOptions(adopt, checkoutRegistrations(), selected);
        const plan = createAgentSetupPlan(current(), "install");
        const view = previewOf(plan, "install", adopt);
        pending = { language, plan, options: current, view };
        result = null;
        log(
          `[shell] agent setup preview adopt=${adopt} files=${view.files.length} conflicts=${view.conflicts.length} kept=${view.kept.length}`,
        );
        return { ok: true, state: snapshot() };
      }),
    previewRemove: () =>
      exclusive(() => {
        // Removal needs no launcher: it only takes out what the setup manifest says setup wrote.
        const language = displayLanguageOf(state.locale);
        const current = () => ({ homeDirectory: home, ...claude, repositoryRoot: home, platform, language });
        const plan = createAgentSetupPlan(current(), "uninstall");
        const view = previewOf(plan, "uninstall", false);
        pending = { language, plan, options: current, view };
        result = null;
        log(
          `[shell] agent setup remove preview files=${view.files.length} conflicts=${view.conflicts.length} kept=${view.kept.length}`,
        );
        return { ok: true, state: snapshot() };
      }),
    apply: (previewId) =>
      exclusive(async () => {
        if (!pending || pending.view.id !== previewId) return { ok: false, reason: "invalid", state: snapshot() };
        if (pending.plan.conflicts.length > 0) return { ok: false, reason: "invalid", state: snapshot() };
        const { plan, view, options: current } = pending;
        // Planned again under the operation lock: a preview the files no longer match is refused whole.
        const run = await runAgentOperation(options.coordinator, state.owner, () =>
          isPlanCurrent(plan, current()) ? commitAgentPlan(plan, journalPath) : null,
        );
        // Another operation (a start, a port change) holds the lock: nothing was written, and the preview stays usable.
        if (run.status === "busy") return { ok: false, reason: "busy", state: snapshot() };
        pending = null;
        if (run.status === "failed") {
          log("[shell] agent setup apply failed inside the operation");
          result = { kind: "failed", code: "APPLY_FAILED" };
          return { ok: false, reason: "failed", errorCode: "APPLY_FAILED", state: snapshot() };
        }
        const applied = run.value;
        if (applied === null) {
          log("[shell] agent setup refused: the files changed since the preview");
          result = { kind: "changed-since-preview" };
          return { ok: false, reason: "failed", errorCode: "externally-modified", state: snapshot() };
        }
        log(
          `[shell] agent setup ${view.mode === "uninstall" ? "remove" : "apply"} ${applied.outcome}${applied.code ? ` ${applied.code}` : ""}`,
        );
        if (applied.outcome === "committed") {
          result = {
            kind: view.mode === "uninstall" ? "removed" : "applied",
            changed: plan.units.filter((unit) => unit.changed).length,
            kept: view.kept,
          };
          selfTest = { outcome: "not-run" };
          return { ok: true, state: snapshot() };
        }
        const code = applied.code ?? applied.outcome;
        const left = applied.outcome === "needs-manual-repair" ? filesLeftByTransaction(applied) : [];
        result = {
          kind: "failed",
          code,
          ...(left.length > 0 ? { manualRepairDisplay: left.map(show).join(", ") } : {}),
        };
        return { ok: false, reason: "failed", errorCode: code, state: snapshot() };
      }),
    discard: () => {
      pending = null;
      return { ok: true, state: snapshot() };
    },
    undo: () =>
      exclusive(() => {
        pending = null;
        const undone = undoAgentSetupOperation(journalPath, { homeDirectory: home });
        log(`[shell] agent setup undo ${undone.status}${undone.code ? ` ${undone.code}` : ""}`);
        if (undone.status === "undone") result = { kind: "undone" };
        else if (undone.status === "nothing-to-undo") result = { kind: "nothing-to-undo" };
        else {
          result = {
            kind: "failed",
            code: undone.code ?? undone.status,
            ...(undone.manualRepairPath ? { manualRepairDisplay: show(undone.manualRepairPath) } : {}),
          };
          return { ok: false, reason: "failed", errorCode: undone.code ?? undone.status, state: snapshot() };
        }
        return { ok: true, state: snapshot() };
      }),
    useCheckoutDatabase: (agent) =>
      exclusive(async () => {
        const entries = checkoutRegistrations().filter((entry) => entry.agent === agent && !entry.owned);
        const database = otherDatabaseOf(entries)?.effectiveDatabase;
        if (!database) return { ok: false, reason: "invalid", state: snapshot() };
        log("[shell] agent page: offering the checkout's database to the database change");
        await options.offerDatabase(database);
        return { ok: true, state: snapshot() };
      }),
    selfTest: () =>
      exclusive(async () => {
        if (!existsSync(shimPath)) {
          selfTest = { outcome: "failed", code: "LAUNCHER_NOT_READY" };
          return { ok: false, reason: "failed", errorCode: "LAUNCHER_NOT_READY", state: snapshot() };
        }
        const probe = await probeMcpHandshake({
          command: shimPath,
          args: ["mcp"],
          cwd: home,
          maskedPaths: [options.paths.runtimeRoot],
          timeoutMs: SELF_TEST_TIMEOUT_MS,
        });
        const outcome: AgentSelfTestOutcome = probe.ok ? "ok" : "failed";
        selfTest = { outcome, elapsedMs: probe.elapsedMs, ...(probe.ok ? {} : { code: probe.code }) };
        log(`[shell] agent self-test ${probe.ok ? "ok" : probe.code} (${probe.elapsedMs} ms)`);
        return probe.ok
          ? { ok: true, state: snapshot() }
          : { ok: false, reason: "failed", errorCode: probe.code, state: snapshot() };
      }),
  };
}
