import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, posix, resolve, win32 } from "node:path";
import type { DisplayLanguage } from "../../../plugins/work-intelligence/scripts/display-language.mjs";
import { adoptClaudeMcp, adoptCodexToml, adoptHooks, createAdoptContext, type AdoptContext } from "./adopt.js";
import { mcpRegistrationKind, isLauncherMcpRegistration } from "./commands.js";
import {
  LAUNCHER_SHIM_BASENAMES,
  MCP_LAUNCHER_RELATIVE_PATH,
  MCP_SERVER_RELATIVE_PATH,
  SKILL_SOURCE_RELATIVE_PATH,
} from "./constants.js";
import { codexDesiredValues, planCodexMcpInstall, planCodexMcpRemoval } from "./codex-mcp.js";
import {
  displayPath,
  backupPathFor,
  fingerprintOf,
  folderBlockingWrites,
  lineEndingNeutralSha256,
  readRegularFile,
  sha256,
} from "./files.js";
import { getClaudeHookSpecs, getClaudeMcpSpec, getCodexHookSpecs } from "./hook-specs.js";
import { inspectAgentPlugins, inspectAgentRegistrations } from "./inspect.js";
import {
  parseJsonFile,
  removeJsonSpec,
  blocksRemoval,
  addJsonSpec,
  serializeJson,
  equalValue,
  type RemovalConflict,
} from "./json-config.js";
import { lossyRewriteOf } from "./lossless.js";
import {
  defaultClaudeMcpPath,
  entryIndex,
  manifestPath,
  parseManifest,
  recordBytes,
  removeEntry,
  setEntry,
} from "./manifest.js";
import { normalizePlanOptions, targetPath } from "./paths.js";
import { commandList } from "./plugins.js";
import { SETUP_TEXT } from "./setup-text.js";
import { codexHooksFeatureFromToml, codexWorkIntelligenceServer } from "./toml.js";
import type {
  AgentSetupComponentId,
  AgentSetupFileMutation,
  AgentSetupFinding,
  AgentSetupPlan,
  AgentSetupPlanOptions,
  AgentSetupUnit,
  AgentSetupUnitId,
  CodexHooksFeature,
  JsonMutationSpec,
  ManagedEntry,
} from "./types.js";

/**
 * A copy byte-identical to a committed version was never customised, so setup may upgrade it without an ownership
 * record. Empty when Git or the history is unavailable, which keeps the conservative refuse-to-overwrite path.
 */
export function publishedSkillHashes(repositoryRoot: string): Set<string> {
  const hashes = new Set<string>();
  const git = (args: string[], input?: string): Buffer =>
    execFileSync("git", ["-C", repositoryRoot, ...args], {
      input,
      stdio: ["pipe", "pipe", "ignore"],
      windowsHide: true,
      maxBuffer: 64 * 1024 * 1024,
    });
  try {
    const commits = git(["rev-list", "HEAD", "--", SKILL_SOURCE_RELATIVE_PATH])
      .toString("utf8")
      .split(/\s+/)
      .filter(Boolean);
    if (!commits.length) return hashes;
    const output = git(
      ["cat-file", "--batch"],
      commits.map((commit) => `${commit}:${SKILL_SOURCE_RELATIVE_PATH}\n`).join(""),
    );
    let offset = 0;
    while (offset < output.length) {
      const headerEnd = output.indexOf(0x0a, offset);
      if (headerEnd < 0) break;
      const header = output.subarray(offset, headerEnd).toString("utf8").split(" ");
      offset = headerEnd + 1;
      if (header[1] !== "blob") continue;
      const size = Number(header[2]);
      hashes.add(lineEndingNeutralSha256(output.subarray(offset, offset + size)));
      offset += size + 1;
    }
  } catch {
    hashes.clear();
  }
  return hashes;
}

export function skillLabel(id: "codexSkill" | "codexLegacySkill" | "claudeSkill"): string {
  if (id === "codexSkill") return "Codex canonical user-scope skill";
  if (id === "codexLegacySkill") return "Codex legacy compatibility skill copy";
  return "Claude Code user-scope skill";
}

export function stageMutation(
  plan: AgentSetupPlan,
  options: AgentSetupPlanOptions,
  path: string,
  label: string,
  before: Buffer | null,
  after: Buffer | null,
  mode: number,
): void {
  if (before?.equals(after ?? Buffer.alloc(0)) && after !== null) return;
  if (before === null && after === null) return;
  if (before && after && before.equals(after)) return;
  const mutation: AgentSetupFileMutation = {
    path,
    label,
    before,
    after,
    mode,
    beforeFingerprint: fingerprintOf(before),
    afterFingerprint: fingerprintOf(after),
  };
  if (before) mutation.backupPath = backupPathFor(path, before, options.now ?? new Date());
  plan.mutations.push(mutation);
  const change = after === null ? "delete" : before ? "update" : "create";
  plan.actions.push(
    SETUP_TEXT.fileChange[plan.language]({
      change,
      label,
      path: displayPath(path, options.homeDirectory),
      ...(mutation.backupPath ? { backup: displayPath(mutation.backupPath, options.homeDirectory) } : {}),
    }),
  );
}

/**
 * A hook command's path sits inside double quotes. Windows runs a launcher hook under PowerShell (Claude Code) or cmd.exe
 * (Codex) and a checkout hook under Git Bash, PowerShell or cmd.exe,
 * which share no escape: `$` and a backtick expand under Git Bash and PowerShell, `%NAME%` under cmd.exe, `"` ends the
 * quotes, PowerShell (Windows only) also ends them at the typographic U+201C, U+201D and U+201E, and a control character
 * ends the command line.
 */
function unsafeInDoubleQuotes(value: string, platform: NodeJS.Platform): boolean {
  const quotes = platform === "win32" ? /[$`%"\u201c\u201d\u201e]/ : /[$`%"]/;
  return quotes.test(value) || [...value].some((char) => char <= "\u001f" || char === "\u007f");
}

/**
 * The launcher command starts with a quoted `.cmd` path, so cmd.exe's quote stripping also makes `^`, `&` and `!` unsafe
 * there; a plain `node "…"` command does not meet that rule.
 */
function launcherShimConflict(
  shimPath: string,
  platform: NodeJS.Platform,
  language: DisplayLanguage,
): string | undefined {
  const windows = platform === "win32";
  if (!(windows ? win32 : posix).isAbsolute(shimPath)) {
    return SETUP_TEXT.shimNotAbsolute[language]();
  }
  if (windows && !/^[A-Za-z]:[\\/]/.test(shimPath)) {
    return SETUP_TEXT.shimNotDrivePath[language]();
  }
  if (unsafeInDoubleQuotes(shimPath, platform) || /[!^&]/.test(shimPath)) {
    return SETUP_TEXT.shimUnsafeCharacters[language]();
  }
  const name = (windows ? win32 : posix).basename(shimPath);
  const allowed = [...LAUNCHER_SHIM_BASENAMES].filter((basename) => basename.endsWith(".cmd") === windows);
  if (!allowed.includes(windows ? name.toLowerCase() : name)) {
    return SETUP_TEXT.shimNameInvalid[language]();
  }
  return undefined;
}

/**
 * Windows only: a checkout hook runs `node "<script>"`. On POSIX the path is single-quoted, where every character is
 * literal. A UNC path is refused because Git Bash reads the leading `\\\\` inside double quotes as one `\\`.
 * @internal test-only
 */
export function checkoutHookScriptConflict(
  scriptPath: string,
  platform: NodeJS.Platform,
  language: DisplayLanguage,
): string | undefined {
  if (platform !== "win32") return undefined;
  if (!/^[A-Za-z]:[\\/]/.test(scriptPath)) {
    return SETUP_TEXT.hookScriptNotDrivePath[language]({ scriptPath });
  }
  if (unsafeInDoubleQuotes(scriptPath, platform)) {
    return SETUP_TEXT.hookScriptUnsafeCharacters[language]({ scriptPath });
  }
  return undefined;
}

/**
 * A write of a file the user also writes. One that cannot be rewritten without losing something of theirs is a
 * conflict instead, so not a byte of it changes.
 */
function stageRewrite(
  plan: AgentSetupPlan,
  options: AgentSetupPlanOptions,
  format: "json" | "toml",
  path: string,
  label: string,
  before: Buffer | null,
  after: Buffer,
  mode: number,
): void {
  const loss = before && lossyRewriteOf(before, format);
  if (loss) {
    addConflict(plan, SETUP_TEXT[loss][plan.language]({ path: displayPath(path, options.homeDirectory) }));
    return;
  }
  stageMutation(plan, options, path, label, before, after, mode);
}

export function addConflict(plan: AgentSetupPlan, message: string): void {
  if (!plan.conflicts.includes(message)) plan.conflicts.push(message);
}

/** The units the plan leaves exactly as they are. */
export function keptUnits(plan: Pick<AgentSetupPlan, "units">): AgentSetupUnit[] {
  return plan.units.filter((unit) => unit.conflicts.length > 0);
}

const UNIT_IDS: readonly AgentSetupUnitId[] = ["codexSkill", "codexLegacySkill", "claudeSkill", "codex", "claude-code"];

function unitOf(id: AgentSetupComponentId): AgentSetupUnitId {
  if (id === "codexSkill" || id === "codexLegacySkill" || id === "claudeSkill") return id;
  return id.startsWith("codex") ? "codex" : "claude-code";
}

/** A record that names no folder means the default one. Every release writes both, so only a hand edit leaves one out. */
function readRecord(bytes: Buffer | null, homeDirectory: string): ReturnType<typeof parseManifest> {
  const parsed = parseManifest(bytes);
  if (!bytes) return parsed;
  return {
    ...parsed,
    manifest: {
      codexHomeDirectory: join(homeDirectory, ".codex"),
      claudeConfigDirectory: join(homeDirectory, ".claude"),
      claudeMcpPath: defaultClaudeMcpPath(homeDirectory),
      ...parsed.manifest,
    },
  };
}

/**
 * write(unit) <=> the unit has no conflict. The unit is planned on a draft, and a draft with a conflict is dropped
 * whole: after a conflict its mutations and records are not usable (an unreadable JSON file is planned as empty).
 */
function planUnit(
  plan: AgentSetupPlan,
  homeDirectory: string,
  components: ManagedEntry[],
  id: AgentSetupUnitId,
  build: (draft: AgentSetupPlan, components: ManagedEntry[], byHand: string[]) => void,
): void {
  const draft: AgentSetupPlan = {
    ...plan,
    actions: [],
    notes: [],
    conflicts: [],
    mutations: [],
    ...(plan.adopted ? { adopted: [] } : {}),
  };
  const draftComponents = [...components];
  const recorded = components.some((entry) => unitOf(entry.id) === id);
  const byHand: string[] = [];
  const label = SETUP_TEXT.unitLabel[plan.language]({ unit: id });
  try {
    build(draft, draftComponents, byHand);
  } catch (error) {
    // The stack overflows on a file nested too deep or too large to walk: this unit's problem, not the run's.
    if (!(error instanceof RangeError)) throw error;
    addConflict(draft, SETUP_TEXT.unitTooDeep[plan.language]({ unit: label }));
  }
  // A folder that refuses the write would undo the other units with it, so it is this unit's conflict. A unit already
  // left alone writes nothing, so its folders are not asked.
  const written = draft.conflicts.length ? [] : draft.mutations;
  for (const folder of new Set(written.map((mutation) => dirname(mutation.path)))) {
    const blocking = folderBlockingWrites(folder);
    if (blocking !== undefined) {
      const path = displayPath(blocking, homeDirectory);
      addConflict(draft, SETUP_TEXT.folderNotWritable[plan.language]({ path }));
    }
  }
  const { conflicts } = draft;
  plan.units.push({
    id,
    label,
    recorded,
    changed: conflicts.length === 0 && draft.mutations.length > 0,
    conflicts,
    keptForHandWritten: conflicts.length > 0 && conflicts.every((conflict) => byHand.includes(conflict)),
  });
  if (conflicts.length) return;
  plan.actions.push(...draft.actions);
  plan.notes.push(...draft.notes);
  plan.mutations.push(...draft.mutations);
  plan.adopted?.push(...(draft.adopted ?? []));
  components.splice(0, components.length, ...draftComponents);
}

/**
 * Whether planning again now gives the same writes and the same units left alone. Every write path asks this right
 * before writing: the transaction only fingerprints the files it writes, so a file of the same unit that needed no write
 * could otherwise disappear after the preview and leave hooks without their registration.
 */
export function isPlanCurrent(plan: AgentSetupPlan, options: AgentSetupPlanOptions): boolean {
  const outcomeOf = ({ conflicts, units, mutations }: AgentSetupPlan): string =>
    JSON.stringify([
      conflicts,
      units,
      mutations.map(({ path, beforeFingerprint, afterFingerprint }) => [path, beforeFingerprint, afterFingerprint]),
    ]);
  return outcomeOf(plan) === outcomeOf(createAgentSetupPlan(options, plan.mode));
}

function registrationKind(value: unknown, options: AgentSetupPlanOptions): "launcher" | "direct" | "other" {
  if (options.target?.kind === "launcher") {
    return isLauncherMcpRegistration(value, options.target.shimPath) ? "launcher" : "other";
  }
  return mcpRegistrationKind(value, options.repositoryRoot);
}

function planJsonFile(
  plan: AgentSetupPlan,
  components: ManagedEntry[],
  options: AgentSetupPlanOptions,
  path: string,
  specs: JsonMutationSpec[],
  byHand: string[],
  adopt?: (root: Record<string, unknown>) => boolean,
): void {
  const { language } = plan;
  const { root, before, mode } = parseJsonFile(path, options.homeDirectory, plan.conflicts, language);
  let changed = adopt?.(root) ?? false;
  for (const spec of specs) {
    const file = displayPath(path, options.homeDirectory);
    changed =
      addJsonSpec(root, components, spec, plan.conflicts, plan.actions, plan.notes, language, file, byHand) || changed;
  }
  if (!changed) return;
  stageRewrite(
    plan,
    options,
    "json",
    path,
    SETUP_TEXT.agentJsonLabel[language](),
    before,
    serializeJson(root, before),
    mode,
  );
}

function planCodexUnit(
  plan: AgentSetupPlan,
  components: ManagedEntry[],
  options: AgentSetupPlanOptions,
  platform: NodeJS.Platform,
  adoptContext: AdoptContext | undefined,
  byHand: string[],
): void {
  const { language } = plan;
  const tomlPath = targetPath("codexMcp", options);
  const tomlFile = readRegularFile(tomlPath);
  if (tomlFile.conflict) addConflict(plan, tomlFile.conflict(language));
  const tomlText = tomlFile.bytes?.toString("utf8") ?? "";
  const adoptedToml = adoptContext ? adoptCodexToml(tomlText, adoptContext, tomlPath) : undefined;
  if (adoptedToml !== undefined) {
    stageRewrite(
      plan,
      options,
      "toml",
      tomlPath,
      SETUP_TEXT.codexMcpLabel[language](),
      tomlFile.bytes,
      Buffer.from(adoptedToml, "utf8"),
      tomlFile.mode,
    );
  } else {
    const recordedEntry = components[entryIndex(components, "codexMcp")];
    const recorded = recordedEntry?.kind === "toml-keys" ? recordedEntry.expected : undefined;
    const desired = codexDesiredValues(options);
    // As in adopt.ts: setup follows the App's database unless it was asked to adopt without one.
    const followsApp =
      options.target?.kind === "launcher" && (!options.adopt || options.appDatabasePath !== undefined)
        ? { ...(options.appDatabasePath !== undefined ? { appDatabase: options.appDatabasePath } : {}) }
        : undefined;
    const step = planCodexMcpInstall(
      tomlText,
      recorded,
      desired,
      (server) => registrationKind(server, options),
      options.repositoryRoot,
      followsApp,
      language,
      recordedEntry?.adopted === true,
    );
    if (step.kind === "conflict") {
      addConflict(plan, step.message);
      if (!recordedEntry && codexWorkIntelligenceServer(tomlText) !== undefined) byHand.push(step.message);
    }
    if (step.kind === "write") {
      stageRewrite(
        plan,
        options,
        "toml",
        tomlPath,
        SETUP_TEXT.codexMcpLabel[language](),
        tomlFile.bytes,
        Buffer.from(step.next, "utf8"),
        tomlFile.mode,
      );
    }
    if (step.kind !== "conflict") {
      plan.actions.push(...step.actions);
      // Following the App, a recorded WORK_INTELLIGENCE_DB is out of the file once the step succeeds; otherwise it stays
      // in both, so the record still proves the App wrote it.
      const expected = { ...(step.follow ?? desired), ...(recorded?.env && !followsApp ? { env: recorded.env } : {}) };
      if (step.owned && !equalValue(recorded, expected)) {
        setEntry(components, {
          id: "codexMcp",
          kind: "toml-keys",
          expected,
          ...(recordedEntry?.adopted ? { adopted: true } : {}),
        });
      }
    }
  }

  const codexFeature = codexHooksFeatureFromToml(tomlText);
  if (codexFeature === "disabled") {
    plan.actions.push(SETUP_TEXT.codexHooksDisabled[language]());
  } else if (codexFeature === "unknown") {
    plan.actions.push(SETUP_TEXT.codexHooksUnknown[language]());
  }
  if (codexFeature === "disabled" || codexFeature === "unknown") return;
  const codexHooksPath = targetPath("codexStopHook", options);
  planJsonFile(
    plan,
    components,
    options,
    codexHooksPath,
    getCodexHookSpecs(options, platform),
    byHand,
    adoptContext && ((root) => adoptHooks(root, "codex", adoptContext, codexHooksPath)),
  );
}

const AGENT_NAMES = { "claude-code": "Claude Code", codex: "Codex" } as const;

/** @internal test-only */
export function installPlan(options: AgentSetupPlanOptions): AgentSetupPlan {
  const { language } = options;
  const plan: AgentSetupPlan = {
    mode: "install",
    language,
    actions: [],
    notes: [],
    conflicts: [],
    units: [],
    mutations: [],
    findings: [],
  };
  options = normalizePlanOptions(options);
  const homeDirectory = options.homeDirectory;
  const repositoryRoot = options.repositoryRoot;
  const launcherTarget = options.target?.kind === "launcher" ? options.target : undefined;
  if (launcherTarget) {
    const platform = options.platform ?? process.platform;
    const shimConflict = launcherShimConflict(launcherTarget.shimPath, platform, language);
    if (shimConflict) addConflict(plan, shimConflict);
  } else {
    if (options.adopt) addConflict(plan, SETUP_TEXT.adoptRequiresLauncher[language]());
    for (const script of ["finalize-reminder.js", "codex-finalize-reminder.js"]) {
      const conflict = checkoutHookScriptConflict(
        join(repositoryRoot, "apps", "mcp", "dist", script),
        options.platform ?? process.platform,
        language,
      );
      if (conflict) addConflict(plan, conflict);
    }
    for (const relativePath of [
      MCP_SERVER_RELATIVE_PATH,
      MCP_LAUNCHER_RELATIVE_PATH,
      "apps/mcp/dist/finalize-reminder.js",
      "apps/mcp/dist/codex-finalize-reminder.js",
    ]) {
      if (!existsSync(join(repositoryRoot, relativePath))) {
        addConflict(plan, SETUP_TEXT.missingBuild[language]({ relativePath }));
      }
    }
  }
  const manifestTarget = manifestPath(homeDirectory);
  const manifestFile = readRegularFile(manifestTarget);
  if (manifestFile.conflict) addConflict(plan, manifestFile.conflict(language));
  const parsedManifest = readRecord(manifestFile.bytes, homeDirectory);
  if (parsedManifest.conflict) addConflict(plan, parsedManifest.conflict(language));
  const directoriesChanged =
    parsedManifest.manifest.components.length > 0 &&
    ((parsedManifest.manifest.codexHomeDirectory &&
      parsedManifest.manifest.codexHomeDirectory !== options.codexHomeDirectory) ||
      (parsedManifest.manifest.claudeConfigDirectory &&
        parsedManifest.manifest.claudeConfigDirectory !== options.claudeConfigDirectory));
  if (directoriesChanged) {
    addConflict(plan, SETUP_TEXT.directoriesChanged[language]());
  }
  const components = parsedManifest.manifest.components;
  const platform = options.platform ?? process.platform;
  // The recorded MCP entry is somewhere Claude Code no longer reads: writing a second one would leave it behind.
  const recordedMcpPath = parsedManifest.manifest.claudeMcpPath;
  const mcpMoved = components.some((entry) => entry.id === "claudeMcp") && recordedMcpPath !== options.claudeMcpPath;
  let adoptContext: AdoptContext | undefined;
  if (launcherTarget && options.adopt) {
    const labels = new Map<AgentSetupComponentId, string>(
      [...getClaudeHookSpecs(options, platform), ...getCodexHookSpecs(options, platform)].map((spec) => [
        spec.id,
        spec.label(language),
      ]),
    );
    labels.set("claudeMcp", SETUP_TEXT.claudeMcpLabel[language]());
    labels.set("codexMcp", SETUP_TEXT.codexMcpLabel[language]());
    plan.adopted = [];
    adoptContext = createAdoptContext({
      plan,
      options,
      components,
      shimPath: launcherTarget.shimPath,
      platform,
      labels,
    });
  }
  // An enabled plugin already provides MCP, skill and hooks for that Agent; registering them again would duplicate them.
  const plugins = inspectAgentPlugins(options);
  const claudePlugin = plugins["claude-code"].commands.length > 0;
  const codexPlugin = plugins.codex.commands.length > 0;
  // An unselected Agent's files are not even read, so a conflict there never blocks the other Agent.
  const selected = new Set(options.agents ?? ["codex", "claude-code"]);
  const skipClaude = claudePlugin || !selected.has("claude-code");
  const skipCodex = codexPlugin || !selected.has("codex");
  for (const agent of ["claude-code", "codex"] as const) {
    const { commands, configured } = plugins[agent];
    if (!commands.length || !selected.has(agent)) continue;
    const listed = commandList(commands);
    const said = [
      configured
        ? SETUP_TEXT.pluginBesideSetup[language]({ commands: listed })
        : SETUP_TEXT.pluginOnly[language]({ agent: AGENT_NAMES[agent], commands: listed }),
      ...(agent === "codex" ? [SETUP_TEXT.codexTrustAfterSwitch[language]()] : []),
    ];
    plan.actions.push(...said);
    plan.notes.push(...said);
  }
  const sourcePath = launcherTarget?.skillSourcePath ?? join(repositoryRoot, SKILL_SOURCE_RELATIVE_PATH);
  const sourceFile = readRegularFile(sourcePath);
  if (sourceFile.conflict || !sourceFile.bytes) {
    addConflict(plan, SETUP_TEXT.skillSourceMissing[language]({ path: displayPath(sourcePath, homeDirectory) }));
  }
  const skillBytes = sourceFile.bytes ?? Buffer.alloc(0);
  const skillHash = sha256(skillBytes);
  let publishedHashes: Set<string> | undefined;
  // Git history only knows the checkout's skill; an App-shipped copy has no published predecessors.
  const isPublishedSkillCopy = (bytes: Buffer): boolean =>
    !launcherTarget && (publishedHashes ??= publishedSkillHashes(repositoryRoot)).has(lineEndingNeutralSha256(bytes));

  for (const id of ["codexSkill", "codexLegacySkill", "claudeSkill"] as const) {
    if (id === "claudeSkill" ? skipClaude : skipCodex) continue;
    planUnit(plan, homeDirectory, components, id, (draft, components) => {
      const path = targetPath(id, options);
      const current = readRegularFile(path);
      if (current.conflict) addConflict(draft, current.conflict(language));
      const owned = components[entryIndex(components, id)];
      const currentHash = current.bytes ? sha256(current.bytes) : undefined;
      if (currentHash === skillHash) {
        if (owned?.kind === "file") setEntry(components, { id, kind: "file", expected: skillHash });
        return;
      }
      const ownedAndUnchanged = owned?.kind === "file" && currentHash === owned.expected;
      if (current.bytes && !ownedAndUnchanged && !isPublishedSkillCopy(current.bytes)) {
        addConflict(draft, SETUP_TEXT.skillDiffers[language]({ path: displayPath(path, homeDirectory) }));
        return;
      }
      stageMutation(draft, options, path, skillLabel(id), current.bytes, skillBytes, current.mode);
      setEntry(components, { id, kind: "file", expected: skillHash });
    });
  }

  if (!skipCodex) {
    planUnit(plan, homeDirectory, components, "codex", (draft, components, byHand) => {
      const adopt = adoptContext && { ...adoptContext, plan: draft, components };
      planCodexUnit(draft, components, options, platform, adopt, byHand);
    });
  }
  if (!skipClaude) {
    planUnit(plan, homeDirectory, components, "claude-code", (draft, components, byHand) => {
      const adopt = adoptContext && { ...adoptContext, plan: draft, components };
      const claudeJsonPath = targetPath("claudeMcp", options);
      if (mcpMoved && !directoriesChanged) {
        addConflict(
          draft,
          SETUP_TEXT.claudeMcpMoved[language]({
            from: displayPath(recordedMcpPath!, homeDirectory),
            to: displayPath(claudeJsonPath, homeDirectory),
          }),
        );
        return;
      }
      const claudeSettingsPath = targetPath("claudeStopHook", options);
      planJsonFile(
        draft,
        components,
        options,
        claudeJsonPath,
        [getClaudeMcpSpec(options)],
        byHand,
        adopt && ((root) => adoptClaudeMcp(root, adopt, claudeJsonPath)),
      );
      planJsonFile(
        draft,
        components,
        options,
        claudeSettingsPath,
        getClaudeHookSpecs(options, platform),
        byHand,
        adopt && ((root) => adoptHooks(root, "claude-code", adopt, claudeSettingsPath)),
      );
    });
  }

  const manifestAfter = components.length
    ? recordBytes(
        {
          codexHomeDirectory: options.codexHomeDirectory,
          claudeConfigDirectory: options.claudeConfigDirectory,
          claudeMcpPath: mcpMoved ? recordedMcpPath : options.claudeMcpPath,
          components,
        },
        homeDirectory,
      )
    : null;
  stageMutation(
    plan,
    options,
    manifestTarget,
    SETUP_TEXT.manifestLabel[language](),
    manifestFile.bytes,
    manifestAfter,
    manifestFile.mode,
  );
  if (!plan.actions.length && !keptUnits(plan).length) plan.actions.push(SETUP_TEXT.installUpToDate[language]());
  plan.findings = inspectAgentRegistrations(options).duplicates;
  return plan;
}

function planUnitRemoval(
  plan: AgentSetupPlan,
  remaining: ManagedEntry[],
  entries: readonly ManagedEntry[],
  options: AgentSetupPlanOptions,
): void {
  const { language } = plan;
  const { homeDirectory } = options;
  const changedJson = new Map<
    string,
    { before: Buffer | null; mode: number; root: Record<string, unknown>; changed: boolean }
  >();
  const loadJson = (target: string) => {
    const existing = changedJson.get(target);
    if (existing) return existing;
    const loaded = parseJsonFile(target, homeDirectory, plan.conflicts, language);
    const result = { before: loaded.before, mode: loaded.mode, root: loaded.root, changed: false };
    changedJson.set(target, result);
    return result;
  };

  const conflictAs =
    (label: string) =>
    (conflict: RemovalConflict): void => {
      plan.conflicts.push(SETUP_TEXT[conflict][language]({ label }));
    };

  for (const entry of entries) {
    const target = targetPath(entry.id, options);
    if (entry.kind === "file") {
      const current = readRegularFile(target);
      if (current.conflict) {
        addConflict(plan, current.conflict(language));
      } else if (!current.bytes) {
        removeEntry(remaining, entry.id);
      } else if (sha256(current.bytes) === entry.expected) {
        stageMutation(plan, options, target, skillLabel(entry.id), current.bytes, null, current.mode);
        removeEntry(remaining, entry.id);
      } else {
        addConflict(plan, SETUP_TEXT.uninstallModified[language]({ path: displayPath(target, homeDirectory) }));
      }
      continue;
    }
    if (entry.kind === "toml-keys") {
      const current = readRegularFile(target);
      if (current.conflict) {
        addConflict(plan, current.conflict(language));
        continue;
      }
      const step = current.bytes
        ? planCodexMcpRemoval(current.bytes.toString("utf8"), entry.expected, language)
        : ({ kind: "gone" } as const);
      if (step.kind === "keep") {
        addConflict(plan, step.message);
        continue;
      }
      if (step.kind === "remove") {
        stageRewrite(
          plan,
          options,
          "toml",
          target,
          SETUP_TEXT.codexMcpLabel[language](),
          current.bytes,
          Buffer.from(step.next, "utf8"),
          current.mode,
        );
      }
      removeEntry(remaining, entry.id);
      continue;
    }
    if (entry.kind === "json-property") {
      const spec = getClaudeMcpSpec(options);
      const targetFile = loadJson(target);
      targetFile.changed =
        removeJsonSpec(targetFile.root, remaining, entry, spec.path, undefined, conflictAs(spec.label(language))) ||
        targetFile.changed;
      continue;
    }
    const platform = options.platform ?? process.platform;
    // The record's ids are validated when it is read, and every hook id has a spec.
    const spec = [...getClaudeHookSpecs(options, platform), ...getCodexHookSpecs(options, platform)].find(
      (item) => item.id === entry.id,
    )!;
    const targetFile = loadJson(target);
    targetFile.changed =
      removeJsonSpec(
        targetFile.root,
        remaining,
        entry,
        spec.path,
        blocksRemoval(spec, entry),
        conflictAs(spec.label(language)),
      ) || targetFile.changed;
  }

  for (const [target, targetFile] of changedJson) {
    if (targetFile.changed)
      stageRewrite(
        plan,
        options,
        "json",
        target,
        SETUP_TEXT.agentJsonLabel[language](),
        targetFile.before,
        serializeJson(targetFile.root, targetFile.before),
        targetFile.mode,
      );
  }
}

/** @internal test-only */
export function uninstallPlan(options: AgentSetupPlanOptions): AgentSetupPlan {
  const { language } = options;
  const plan: AgentSetupPlan = {
    mode: "uninstall",
    language,
    actions: [],
    notes: [],
    conflicts: [],
    units: [],
    mutations: [],
    findings: [],
  };
  options = normalizePlanOptions(options);
  if (options.adopt) addConflict(plan, SETUP_TEXT.adoptRequiresLauncher[language]());
  const homeDirectory = options.homeDirectory;
  const path = manifestPath(homeDirectory);
  const file = readRegularFile(path);
  if (file.conflict) addConflict(plan, file.conflict(language));
  const parsed = readRecord(file.bytes, homeDirectory);
  if (parsed.conflict) addConflict(plan, parsed.conflict(language));
  options = normalizePlanOptions({
    ...options,
    codexHomeDirectory: parsed.manifest.codexHomeDirectory ?? options.codexHomeDirectory,
    claudeConfigDirectory: parsed.manifest.claudeConfigDirectory ?? options.claudeConfigDirectory,
    claudeMcpPath: parsed.manifest.claudeMcpPath ?? options.claudeMcpPath,
  });
  if (!file.bytes) {
    plan.actions.push(SETUP_TEXT.uninstallNoRecord[language]());
    return plan;
  }
  const remaining = [...parsed.manifest.components];
  for (const id of UNIT_IDS) {
    const entries = parsed.manifest.components.filter((entry) => unitOf(entry.id) === id);
    if (!entries.length) continue;
    planUnit(plan, homeDirectory, remaining, id, (draft, remaining) =>
      planUnitRemoval(draft, remaining, entries, options),
    );
  }
  const remainingManifest = remaining.length
    ? recordBytes(
        {
          codexHomeDirectory: options.codexHomeDirectory,
          claudeConfigDirectory: options.claudeConfigDirectory,
          claudeMcpPath: options.claudeMcpPath,
          components: remaining,
        },
        homeDirectory,
      )
    : null;
  stageMutation(plan, options, path, SETUP_TEXT.manifestLabel[language](), file.bytes, remainingManifest, file.mode);
  if (!plan.actions.length && !keptUnits(plan).length) plan.actions.push(SETUP_TEXT.uninstallNothing[language]());
  return plan;
}

export function inspectAgentSkillCopies(
  homeDirectory: string,
  repositoryRoot: string,
  codexHomeDirectory?: string,
  claudeConfigDirectory?: string,
): AgentSetupFinding[] {
  const options = normalizePlanOptions({ homeDirectory, repositoryRoot, codexHomeDirectory, claudeConfigDirectory });
  const sourcePath = join(options.repositoryRoot, SKILL_SOURCE_RELATIVE_PATH);
  const source = readRegularFile(sourcePath);
  const ids = ["codexSkill", "codexLegacySkill", "claudeSkill"] as const;
  return ids.map((id) => {
    const path = targetPath(id, options);
    const current = readRegularFile(path);
    if (source.conflict || !source.bytes) return { componentId: id, state: "unreadable", reason: "no-source" };
    if (current.conflict) return { componentId: id, state: "unreadable", reason: "unreadable" };
    if (!current.bytes) {
      const reason =
        id === "codexLegacySkill" ? "missing-legacy" : id === "codexSkill" ? "missing-canonical" : "missing-claude";
      return { componentId: id, state: "missing", reason };
    }
    return sha256(current.bytes) === sha256(source.bytes)
      ? { componentId: id, state: "current", reason: id === "codexLegacySkill" ? "current-legacy" : "current" }
      : { componentId: id, state: "stale", reason: id === "codexLegacySkill" ? "stale-legacy" : "stale" };
  });
}

export function inspectCodexHooksFeature(homeDirectory: string, codexHomeDirectory?: string): CodexHooksFeature {
  const path = join(resolve(codexHomeDirectory ?? join(homeDirectory, ".codex")), "config.toml");
  const file = readRegularFile(path);
  if (file.conflict) return "unknown";
  return codexHooksFeatureFromToml(file.bytes?.toString("utf8"));
}

export function createAgentSetupPlan(
  options: AgentSetupPlanOptions,
  mode: "install" | "uninstall" = "install",
): AgentSetupPlan {
  return mode === "install" ? installPlan(options) : uninstallPlan(options);
}
