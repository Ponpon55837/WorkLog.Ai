import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join, posix, resolve, win32 } from "node:path";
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
  lineEndingNeutralSha256,
  readRegularFile,
  sha256,
  JSON_OBJECT,
} from "./files.js";
import { getClaudeHookSpecs, getClaudeMcpSpec, getCodexHookSpecs } from "./hook-specs.js";
import { inspectAgentRegistrations } from "./inspect.js";
import { parseJsonFile, removeJsonSpec, addJsonSpec, serializeJson, equalValue } from "./json-config.js";
import { entryIndex, manifestPath, parseManifest, removeEntry, setEntry } from "./manifest.js";
import { normalizePlanOptions, targetPath } from "./paths.js";
import { readClaudePluginEnabled, readCodexPluginEnabled } from "./plugins.js";
import { codexHooksFeatureFromToml } from "./toml.js";
import type {
  AgentSetupComponentId,
  AgentSetupFileMutation,
  AgentSetupFinding,
  AgentSetupPlan,
  AgentSetupPlanOptions,
  CodexHooksFeature,
  JsonMutationSpec,
  ReadFileResult,
  SetupManifest,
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
  const verb = after === null ? "移除" : before ? "更新" : "建立";
  plan.actions.push(
    `${verb} ${label}：${displayPath(path, options.homeDirectory)}${mutation.backupPath ? `（備份：${displayPath(mutation.backupPath, options.homeDirectory)}）` : ""}`,
  );
}

// The App cannot see which Claude Code is installed, so the preview says what the new form needs.
const POWERSHELL_HOOK_NOTE =
  "Claude Code 的 hook 會改由 PowerShell 執行，需要 Claude Code 2.1.84 以上。2.1.80 以前會讓回合無法結束並持續消耗用量，請先更新 Claude Code。";

function countPowerShellHooks(value: unknown): number {
  if (Array.isArray(value)) return value.reduce<number>((total, item) => total + countPowerShellHooks(item), 0);
  if (!JSON_OBJECT(value)) return 0;
  const own = value.shell === "powershell" && typeof value.command === "string" ? 1 : 0;
  return Object.values(value).reduce<number>((total, item) => total + countPowerShellHooks(item), own);
}

function writesPowerShellHook(before: Buffer | null, after: unknown): boolean {
  const previous: unknown = before ? JSON.parse(before.toString("utf8")) : {};
  return countPowerShellHooks(after) > countPowerShellHooks(previous);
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
function launcherShimConflict(shimPath: string, platform: NodeJS.Platform): string | undefined {
  const windows = platform === "win32";
  if (!(windows ? win32 : posix).isAbsolute(shimPath)) {
    return "launcher-shim-not-absolute：launcher shim 路徑必須是絕對路徑；保留且拒絕修改。";
  }
  if (windows && !/^[A-Za-z]:[\\/]/.test(shimPath)) {
    return "launcher-shim-not-drive-path：launcher shim 路徑必須是 X:\\ 磁碟路徑，不接受 UNC 或裝置路徑；保留且拒絕修改。";
  }
  if (unsafeInDoubleQuotes(shimPath, platform) || /[!^&]/.test(shimPath)) {
    return "launcher-shim-unsafe-characters：launcher shim 路徑含有會破壞或注入 hook 指令的字元；保留且拒絕修改。";
  }
  const name = (windows ? win32 : posix).basename(shimPath);
  const allowed = [...LAUNCHER_SHIM_BASENAMES].filter((basename) => basename.endsWith(".cmd") === windows);
  if (!allowed.includes(windows ? name.toLowerCase() : name)) {
    return "launcher-shim-name-invalid：launcher shim 檔名不是固定的 work-intelligence-launcher shim；保留且拒絕修改。";
  }
  return undefined;
}

/**
 * Windows only: a checkout hook runs `node "<script>"`. On POSIX the path is single-quoted, where every character is
 * literal. A UNC path is refused because Git Bash reads the leading `\\\\` inside double quotes as one `\\`.
 * @internal test-only
 */
export function checkoutHookScriptConflict(scriptPath: string, platform: NodeJS.Platform): string | undefined {
  if (platform !== "win32") return undefined;
  if (!/^[A-Za-z]:[\\/]/.test(scriptPath)) {
    return `hook-script-not-drive-path：hook 指令稿路徑必須是 X:\\ 磁碟路徑，不接受 UNC 或裝置路徑（${scriptPath}）；保留且拒絕修改。`;
  }
  if (unsafeInDoubleQuotes(scriptPath, platform)) {
    return `hook-script-unsafe-characters：hook 指令稿路徑含有 $、反引號、%、雙引號（" 或 “ ” „）或控制字元，執行 hook 的 shell 會改寫路徑（${scriptPath}）；請把 WorkLog.Ai 移到名稱不含這些字元的資料夾，或改用桌面 App 安裝 Agent 連線；保留且拒絕修改。`;
  }
  return undefined;
}

export function addConflict(plan: AgentSetupPlan, message: string): void {
  if (!plan.conflicts.includes(message)) plan.conflicts.push(message);
}

const ADOPT_REQUIRES_LAUNCHER = "adopt-requires-launcher：改由桌面 App 管理只能搭配 launcher 目標；保留且拒絕修改。";

function registrationKind(value: unknown, options: AgentSetupPlanOptions): "launcher" | "direct" | "other" {
  if (options.target?.kind === "launcher") {
    return isLauncherMcpRegistration(value, options.target.shimPath) ? "launcher" : "other";
  }
  return mcpRegistrationKind(value, options.repositoryRoot);
}

/** @internal test-only */
export function installPlan(options: AgentSetupPlanOptions): AgentSetupPlan {
  const plan: AgentSetupPlan = { mode: "install", actions: [], conflicts: [], mutations: [], findings: [] };
  options = normalizePlanOptions(options);
  const homeDirectory = options.homeDirectory;
  const repositoryRoot = options.repositoryRoot;
  const launcherTarget = options.target?.kind === "launcher" ? options.target : undefined;
  if (launcherTarget) {
    const platform = options.platform ?? process.platform;
    const shimConflict = launcherShimConflict(launcherTarget.shimPath, platform);
    if (shimConflict) addConflict(plan, shimConflict);
  } else {
    if (options.adopt) addConflict(plan, ADOPT_REQUIRES_LAUNCHER);
    for (const script of ["finalize-reminder.js", "codex-finalize-reminder.js"]) {
      const conflict = checkoutHookScriptConflict(
        join(repositoryRoot, "apps", "mcp", "dist", script),
        options.platform ?? process.platform,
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
        addConflict(plan, `缺少 ${relativePath}；請先執行 pnpm build，再重新預覽。`);
      }
    }
  }
  const manifestTarget = manifestPath(homeDirectory);
  const manifestFile = readRegularFile(manifestTarget);
  if (manifestFile.conflict) addConflict(plan, manifestFile.conflict);
  const parsedManifest = parseManifest(manifestFile.bytes);
  if (parsedManifest.conflict) addConflict(plan, parsedManifest.conflict);
  if (
    parsedManifest.manifest.components.length > 0 &&
    ((parsedManifest.manifest.codexHomeDirectory &&
      parsedManifest.manifest.codexHomeDirectory !== options.codexHomeDirectory) ||
      (parsedManifest.manifest.claudeConfigDirectory &&
        parsedManifest.manifest.claudeConfigDirectory !== options.claudeConfigDirectory))
  ) {
    addConflict(
      plan,
      "安裝時使用的 CODEX_HOME 或 CLAUDE_CONFIG_DIR 已變更；請先用原設定解除安裝，避免操作到其他設定目錄。",
    );
  }
  const components = parsedManifest.manifest.components;
  const platform = options.platform ?? process.platform;
  let adoptContext: AdoptContext | undefined;
  if (launcherTarget && options.adopt) {
    const labels = new Map<AgentSetupComponentId, string>(
      [...getClaudeHookSpecs(options, platform), ...getCodexHookSpecs(options, platform)].map((spec) => [
        spec.id,
        spec.label,
      ]),
    );
    labels.set("claudeMcp", "Claude MCP 註冊");
    labels.set("codexMcp", "Codex MCP 註冊");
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
  const claudePlugin = readClaudePluginEnabled(options.claudeConfigDirectory!);
  const codexPlugin = readCodexPluginEnabled(options.codexHomeDirectory!);
  // An unselected Agent's files are not even read, so a conflict there never blocks the other Agent.
  const selected = new Set(options.agents ?? ["codex", "claude-code"]);
  const skipClaude = claudePlugin || !selected.has("claude-code");
  const skipCodex = codexPlugin || !selected.has("codex");
  if (claudePlugin) {
    plan.actions.push(
      "Claude Code 已啟用 work-intelligence plugin，略過手動註冊（plugin 已提供 MCP、skill 與 hook）。",
    );
  }
  if (codexPlugin) {
    plan.actions.push("Codex 已啟用 work-intelligence plugin，略過手動註冊（plugin 已提供 MCP、skill 與 hook）。");
  }
  const sourcePath = launcherTarget?.skillSourcePath ?? join(repositoryRoot, SKILL_SOURCE_RELATIVE_PATH);
  const sourceFile = readRegularFile(sourcePath);
  if (sourceFile.conflict || !sourceFile.bytes) {
    addConflict(plan, `找不到可安裝的 work-intelligence skill：${displayPath(sourcePath, homeDirectory)}。`);
  }
  const skillBytes = sourceFile.bytes ?? Buffer.alloc(0);
  const skillHash = sha256(skillBytes);
  let publishedHashes: Set<string> | undefined;
  // Git history only knows the checkout's skill; an App-shipped copy has no published predecessors.
  const isPublishedSkillCopy = (bytes: Buffer): boolean =>
    !launcherTarget && (publishedHashes ??= publishedSkillHashes(repositoryRoot)).has(lineEndingNeutralSha256(bytes));

  for (const id of ["codexSkill", "codexLegacySkill", "claudeSkill"] as const) {
    if (id === "claudeSkill" ? skipClaude : skipCodex) continue;
    const path = targetPath(id, options);
    const current = readRegularFile(path);
    if (current.conflict) addConflict(plan, current.conflict);
    const ownedIndex = entryIndex(components, id);
    const owned = ownedIndex >= 0 ? components[ownedIndex] : undefined;
    const currentHash = current.bytes ? sha256(current.bytes) : undefined;
    if (currentHash === skillHash) {
      if (owned?.kind === "file") setEntry(components, { id, kind: "file", expected: skillHash });
      continue;
    }
    const ownedAndUnchanged = owned?.kind === "file" && currentHash === owned.expected;
    if (current.bytes && !ownedAndUnchanged && !isPublishedSkillCopy(current.bytes)) {
      addConflict(plan, `${displayPath(path, homeDirectory)} 已有不同內容；保留且拒絕覆寫。`);
      continue;
    }
    stageMutation(plan, options, path, skillLabel(id), current.bytes, skillBytes, current.mode);
    setEntry(components, { id, kind: "file", expected: skillHash });
  }

  const tomlPath = targetPath("codexMcp", options);
  const tomlFile: ReadFileResult = skipCodex ? { bytes: null, mode: 0o600 } : readRegularFile(tomlPath);
  if (tomlFile.conflict) addConflict(plan, tomlFile.conflict);
  const tomlText = tomlFile.bytes?.toString("utf8") ?? "";
  const adoptedToml = !skipCodex && adoptContext ? adoptCodexToml(tomlText, adoptContext, tomlPath) : undefined;
  if (skipCodex) {
    // A plugin registers the MCP server, or Codex was not selected; leave config.toml alone.
  } else if (adoptedToml !== undefined) {
    stageMutation(
      plan,
      options,
      tomlPath,
      "Codex MCP 註冊",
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
      launcherTarget !== undefined && (!options.adopt || options.appDatabasePath !== undefined)
        ? { ...(options.appDatabasePath !== undefined ? { appDatabase: options.appDatabasePath } : {}) }
        : undefined;
    const step = planCodexMcpInstall(
      tomlText,
      recorded,
      desired,
      (server) => registrationKind(server, options),
      repositoryRoot,
      followsApp,
    );
    if (step.kind === "conflict") addConflict(plan, step.message);
    if (step.kind === "write") {
      stageMutation(
        plan,
        options,
        tomlPath,
        "Codex MCP 註冊",
        tomlFile.bytes,
        Buffer.from(step.next, "utf8"),
        tomlFile.mode,
      );
    }
    if (step.kind !== "conflict") {
      plan.actions.push(...step.actions);
      // Following the App, a recorded WORK_INTELLIGENCE_DB is out of the file once the step succeeds; otherwise it stays
      // in both, so the record still proves the App wrote it.
      const expected = { ...desired, ...(recorded?.env && !followsApp ? { env: recorded.env } : {}) };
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

  const codexFeature = skipCodex ? "enabled" : codexHooksFeatureFromToml(tomlText);
  if (codexFeature === "disabled") {
    plan.actions.push("保留 ~/.codex/config.toml 的 [features].hooks=false；略過 Codex hooks 設定。");
  } else if (codexFeature === "unknown") {
    plan.actions.push("無法安全判斷 Codex hooks 是否停用；保留設定並略過 Codex hooks。");
  }

  const jsonFileChanges = new Map<
    string,
    { before: Buffer | null; mode: number; root: Record<string, unknown>; changed: boolean }
  >();
  const mutateJson = (path: string, specs: JsonMutationSpec[], adopt?: (root: Record<string, unknown>) => boolean) => {
    const loaded = parseJsonFile(path, homeDirectory, plan.conflicts);
    const changes = { before: loaded.before, mode: loaded.mode, root: loaded.root, changed: false };
    changes.changed = adopt?.(loaded.root) ?? false;
    for (const spec of specs)
      changes.changed = addJsonSpec(changes.root, components, spec, plan.conflicts, plan.actions) || changes.changed;
    jsonFileChanges.set(path, changes);
  };

  if (!skipClaude) {
    const claudeJsonPath = targetPath("claudeMcp", options);
    const claudeSettingsPath = targetPath("claudeStopHook", options);
    mutateJson(
      claudeJsonPath,
      [getClaudeMcpSpec(options)],
      adoptContext && ((root) => adoptClaudeMcp(root, adoptContext, claudeJsonPath)),
    );
    mutateJson(
      claudeSettingsPath,
      getClaudeHookSpecs(options, platform),
      adoptContext && ((root) => adoptHooks(root, "claude-code", adoptContext, claudeSettingsPath)),
    );
  }
  if (!skipCodex && codexFeature !== "disabled" && codexFeature !== "unknown") {
    const codexHooksPath = targetPath("codexStopHook", options);
    mutateJson(
      codexHooksPath,
      getCodexHookSpecs(options, platform),
      adoptContext && ((root) => adoptHooks(root, "codex", adoptContext, codexHooksPath)),
    );
  }

  for (const [path, file] of jsonFileChanges) {
    if (file.changed)
      stageMutation(
        plan,
        options,
        path,
        "Agent JSON 設定",
        file.before,
        serializeJson(file.root, file.before),
        file.mode,
      );
  }

  const nextManifest: SetupManifest = {
    version: 2,
    codexHomeDirectory: options.codexHomeDirectory,
    claudeConfigDirectory: options.claudeConfigDirectory,
    components,
  };
  const manifestAfter = components.length ? Buffer.from(JSON.stringify(nextManifest, null, 2) + "\n", "utf8") : null;
  stageMutation(
    plan,
    options,
    manifestTarget,
    "Work Intelligence 安裝紀錄",
    manifestFile.bytes,
    manifestAfter,
    manifestFile.mode,
  );
  const claudeSettings = jsonFileChanges.get(targetPath("claudeStopHook", options));
  if (!plan.conflicts.length && claudeSettings && writesPowerShellHook(claudeSettings.before, claudeSettings.root)) {
    plan.actions.push(POWERSHELL_HOOK_NOTE);
  }
  if (!plan.actions.length) plan.actions.push("Codex 與 Claude Code 的 MCP、skill 及可用 hooks 已符合設定；不需變更。");
  plan.findings = inspectAgentRegistrations(options).duplicates;
  return plan;
}

/** @internal test-only */
export function uninstallPlan(options: AgentSetupPlanOptions): AgentSetupPlan {
  const plan: AgentSetupPlan = { mode: "uninstall", actions: [], conflicts: [], mutations: [], findings: [] };
  options = normalizePlanOptions(options);
  if (options.adopt) addConflict(plan, ADOPT_REQUIRES_LAUNCHER);
  const homeDirectory = options.homeDirectory;
  const path = manifestPath(homeDirectory);
  const file = readRegularFile(path);
  if (file.conflict) addConflict(plan, file.conflict);
  const parsed = parseManifest(file.bytes);
  if (parsed.conflict) addConflict(plan, parsed.conflict);
  options = normalizePlanOptions({
    ...options,
    codexHomeDirectory: parsed.manifest.codexHomeDirectory ?? options.codexHomeDirectory,
    claudeConfigDirectory: parsed.manifest.claudeConfigDirectory ?? options.claudeConfigDirectory,
  });
  if (!file.bytes) {
    plan.actions.push("沒有 Work Intelligence 安裝紀錄；未移除任何設定。");
    return plan;
  }
  const remaining = [...parsed.manifest.components];
  const changedJson = new Map<
    string,
    { before: Buffer | null; mode: number; root: Record<string, unknown>; changed: boolean }
  >();
  const loadJson = (target: string) => {
    const existing = changedJson.get(target);
    if (existing) return existing;
    const loaded = parseJsonFile(target, homeDirectory, plan.conflicts);
    const result = { before: loaded.before, mode: loaded.mode, root: loaded.root, changed: false };
    changedJson.set(target, result);
    return result;
  };

  for (const entry of parsed.manifest.components) {
    const target = targetPath(entry.id, options);
    if (entry.kind === "file") {
      const current = readRegularFile(target);
      if (current.conflict) {
        addConflict(plan, current.conflict);
      } else if (!current.bytes) {
        removeEntry(remaining, entry.id);
      } else if (sha256(current.bytes) === entry.expected) {
        stageMutation(plan, options, target, skillLabel(entry.id), current.bytes, null, current.mode);
        removeEntry(remaining, entry.id);
      } else {
        addConflict(plan, `${displayPath(target, homeDirectory)} 已在安裝後修改；保留且不解除安裝。`);
      }
      continue;
    }
    if (entry.kind === "toml-keys") {
      const current = readRegularFile(target);
      if (current.conflict) {
        addConflict(plan, current.conflict);
        continue;
      }
      const step = current.bytes
        ? planCodexMcpRemoval(current.bytes.toString("utf8"), entry.expected)
        : ({ kind: "gone" } as const);
      if (step.kind === "keep") {
        addConflict(plan, step.message);
        continue;
      }
      if (step.kind === "remove") {
        stageMutation(
          plan,
          options,
          target,
          "Codex MCP 註冊",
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
        removeJsonSpec(targetFile.root, remaining, entry, spec.path, undefined, plan.conflicts, "Claude MCP 註冊") ||
        targetFile.changed;
      continue;
    }
    const platform = options.platform ?? process.platform;
    const spec = [...getClaudeHookSpecs(options, platform), ...getCodexHookSpecs(options, platform)].find(
      (item) => item.id === entry.id,
    );
    if (!spec) {
      addConflict(plan, `無法識別 ${entry.id} 的安裝項目；保留安裝紀錄。`);
      continue;
    }
    const targetFile = loadJson(target);
    targetFile.changed =
      removeJsonSpec(targetFile.root, remaining, entry, spec.path, spec.similar, plan.conflicts, spec.label) ||
      targetFile.changed;
  }

  for (const [target, targetFile] of changedJson) {
    if (targetFile.changed)
      stageMutation(
        plan,
        options,
        target,
        "Agent JSON 設定",
        targetFile.before,
        serializeJson(targetFile.root, targetFile.before),
        targetFile.mode,
      );
  }
  const remainingManifest = remaining.length
    ? Buffer.from(
        JSON.stringify(
          {
            version: 2,
            codexHomeDirectory: options.codexHomeDirectory,
            claudeConfigDirectory: options.claudeConfigDirectory,
            components: remaining,
          },
          null,
          2,
        ) + "\n",
        "utf8",
      )
    : null;
  stageMutation(plan, options, path, "Work Intelligence 安裝紀錄", file.bytes, remainingManifest, file.mode);
  if (!plan.actions.length) plan.actions.push("沒有可安全移除的 Work Intelligence 設定。");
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
    if (source.conflict || !source.bytes) {
      return { componentId: id, state: "unreadable", detail: "找不到 repo 內的 canonical work-intelligence skill。" };
    }
    if (current.conflict) return { componentId: id, state: "unreadable", detail: "無法安全讀取 user-scope skill。" };
    if (!current.bytes) {
      const detail =
        id === "codexLegacySkill"
          ? "尚未安裝 CODEX_HOME 下的 Codex legacy compatibility skill 複本。"
          : id === "codexSkill"
            ? "尚未安裝 home/.agents/skills 下的 Codex canonical skill。"
            : "尚未安裝 Claude Code user-scope skill。";
      return { componentId: id, state: "missing", detail };
    }
    return sha256(current.bytes) === sha256(source.bytes)
      ? {
          componentId: id,
          state: "current",
          detail:
            id === "codexLegacySkill"
              ? "CODEX_HOME 下的 compatibility 複本與 canonical skill 內容完全相同。"
              : "內容與 repo 內的 canonical skill 完全相同。",
        }
      : {
          componentId: id,
          state: "stale",
          detail:
            id === "codexLegacySkill"
              ? "CODEX_HOME 下的 compatibility 複本與 repo 內版本不同。"
              : "user-scope skill 與 repo 內版本不同。",
        };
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
