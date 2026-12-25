import type { DisplayLanguage } from "../../../plugins/work-intelligence/scripts/display-language.mjs";
import type { AgentSetupUnitId, AgentSkillReason } from "./types.js";

type FileChange = "create" | "update" | "delete";

/** Which database sentence follows an adopted entry. */
export interface DatabaseNote {
  kind: "same-as-app" | "kept" | "app-later";
  database: string;
}

/** Paths, command names, field names and codes are passed in or written as they are in every language. */
interface Params {
  fileChange: { change: FileChange; label: string; path: string; backup?: string };
  shimNotAbsolute: void;
  shimNotDrivePath: void;
  shimUnsafeCharacters: void;
  shimNameInvalid: void;
  hookScriptNotDrivePath: { scriptPath: string };
  hookScriptUnsafeCharacters: { scriptPath: string };
  adoptRequiresLauncher: void;
  missingBuild: { relativePath: string };
  locationMoved: { agent: string; from: string; to: string };
  claudeMcpLabel: void;
  codexMcpLabel: void;
  agentJsonLabel: void;
  manifestLabel: void;
  claudeCompactHookLabel: void;
  codexCompactHookLabel: void;
  pluginStopped: { commands: string; both: boolean };
  pluginNotFound: { commands: string };
  pluginTurnOff: { agent: string; path: string };
  codexTrustAfterSwitch: void;
  skillSourceMissing: { path: string };
  skillDiffers: { path: string };
  codexHooksDisabled: void;
  codexHooksUnknown: void;
  installUpToDate: void;
  uninstallNoRecord: void;
  uninstallModified: { path: string };
  unitLabel: { unit: AgentSetupUnitId };
  uninstallNothing: void;
  skillFinding: { finding: AgentSkillReason };
  scriptNotAbsolute: void;
  scriptMismatch: { candidates: readonly string[] };
  pnpmArgumentNotText: void;
  pnpmDirectoryIncomplete: void;
  pnpmNotPlainStart: void;
  pnpmNoStartScript: void;
  cwdNotText: void;
  pnpmDirectoryNotAbsolute: void;
  notCommandForm: void;
  commandNotNodeOrPnpm: void;
  argsNotSingleScript: void;
  envUnsupported: void;
  envSelectsLocation: { names: readonly string[] };
  databaseNotRegularPath: { variable: string };
  hookNotNodeRun: void;
  hookNotPlainNode: void;
  hookUnparsable: void;
  hookNotNodeScriptForm: void;
  eventNotManaged: { event: string };
  multipleFinalizeHooks: void;
  tomlNotPlainTable: void;
  tomlCommandArgsUnsafe: void;
  tomlCwdUnsafe: void;
  tomlDatabaseUnsafe: { variable: string };
  tomlEnvUnsafe: { variable: string };
  adoptLabel: { label: string; location: string };
  adoptUnsafeRewrite: { label: string; reason?: string };
  adoptOutsideList: { label: string; root: string };
  adoptOtherDatabase: { label: string; database?: string };
  adoptAgentOtherDatabase: { label: string };
  adoptedRegistration: { label: string; location: string; root: string; note?: DatabaseNote };
  databaseUnsetFollowsApp: { label: string; variable: string };
  databaseRemovedFollowsApp: { label: string; variable: string };
  databaseUnsetWritten: { label: string; variable: string; path: string };
  databaseRelativeRewritten: { label: string; variable: string; from: string; to: string };
  removedDuplicateHook: { label: string; location: string; root: string };
  tomlDatabaseRemoveUnsafe: { label: string; location: string; variable: string };
  tomlRewriteMismatch: { label: string; location: string };
  codexUnparseable: { server: string };
  codexUnparseableKept: { server: string };
  codexNotTable: { server: string };
  codexNotTableKept: { server: string };
  codexUnsafeWrite: { server: string };
  codexUnsafeRemove: { server: string };
  codexUrlTransport: { server: string };
  codexKeepLauncher: void;
  codexUpgradedDirect: void;
  codexDroppedRecordedDatabase: { server: string; variable: string };
  droppedAppDatabase: { path: string; server: string; variable: string };
  codexUnsafeDatabaseRemove: { server: string; variable: string };
  codexKeepDirect: void;
  otherDatabase: { path: string; keys: readonly string[] };
  codexHandWritten: { server: string; differs: readonly string[]; missing: readonly string[] };
  codexKeysChanged: { keys: readonly string[] };
  codexKeysChangedKept: { keys: readonly string[] };
  fileNotJsonObject: { path: string };
  folderNotWritable: { path: string };
  unitTooDeep: { unit: string };
  lossyEncoding: { path: string };
  lossyDuplicateKey: { path: string };
  lossyNumber: { path: string };
  settingUnsupported: { label: string };
  keptExisting: { label: string };
  upgradedExisting: { label: string };
  settingDiffers: { label: string };
  notArray: { label: string };
  hookModifiedNoDuplicate: { label: string };
  upgradedMatcher: { label: string };
  similarCustom: { label: string };
  similarElsewhere: { label: string; path: string; location: string };
  bothPlaces: { label: string; path: string; location: string };
  matcherKept: { label: string; path: string; matcher: string };
  added: { label: string };
  removeChanged: { label: string };
  removeArrayChanged: { label: string };
  removeHookModified: { label: string };
  manifestFormat: void;
  manifestUnknownItem: void;
  manifestCodexUnreadable: void;
  manifestDuplicate: void;
  manifestNotJson: void;
  fileNotRegular: { path: string };
  fileUnreadable: { path: string };
  unsafeRead: { path: string };
  changedSincePreview: { path: string };
  backupExists: { path: string };
  applyFailed: void;
  rollbackFailed: { parts: readonly string[] };
  diffTooLarge: void;
}

const FILE_CHANGE_ZH: Record<FileChange, string> = { create: "建立", update: "更新", delete: "移除" };
const FILE_CHANGE_EN: Record<FileChange, string> = { create: "Create", update: "Update", delete: "Remove" };

const UNIT_LABEL_ZH: Record<AgentSetupUnitId, string> = {
  codexSkill: "Codex skill（~/.agents）",
  codexLegacySkill: "Codex 相容用 skill 複本（CODEX_HOME）",
  claudeSkill: "Claude Code skill",
  codex: "Codex 的 MCP 註冊與 hooks",
  "claude-code": "Claude Code 的 MCP 註冊與 hooks",
};
const UNIT_LABEL_EN: Record<AgentSetupUnitId, string> = {
  codexSkill: "Codex skill (~/.agents)",
  codexLegacySkill: "Codex compatibility skill copy (CODEX_HOME)",
  claudeSkill: "Claude Code skill",
  codex: "Codex MCP registration and hooks",
  "claude-code": "Claude Code MCP registration and hooks",
};

const SKILL_FINDING_ZH: Record<AgentSkillReason, string> = {
  "no-source": "找不到 repo 內的 canonical work-intelligence skill。",
  unreadable: "無法安全讀取 user-scope skill。",
  "missing-legacy": "尚未安裝 CODEX_HOME 下的 Codex legacy compatibility skill 複本。",
  "missing-canonical": "尚未安裝 home/.agents/skills 下的 Codex canonical skill。",
  "missing-claude": "尚未安裝 Claude Code user-scope skill。",
  "current-legacy": "CODEX_HOME 下的 compatibility 複本與 canonical skill 內容完全相同。",
  current: "內容與 repo 內的 canonical skill 完全相同。",
  "stale-legacy": "CODEX_HOME 下的 compatibility 複本與 repo 內版本不同。",
  stale: "user-scope skill 與 repo 內版本不同。",
};

const SKILL_FINDING_EN: Record<AgentSkillReason, string> = {
  "no-source": "The canonical work-intelligence skill in the repo was not found.",
  unreadable: "The user-scope skill cannot be read safely.",
  "missing-legacy": "The Codex legacy compatibility skill copy under CODEX_HOME is not installed yet.",
  "missing-canonical": "The Codex canonical skill under home/.agents/skills is not installed yet.",
  "missing-claude": "The Claude Code user-scope skill is not installed yet.",
  "current-legacy": "The compatibility copy under CODEX_HOME is identical to the canonical skill.",
  current: "The content is identical to the canonical skill in the repo.",
  "stale-legacy": "The compatibility copy under CODEX_HOME differs from the version in the repo.",
  stale: "The user-scope skill differs from the version in the repo.",
};

/** The text setup shows, one entry per language. An entry carries its own separators. */
export const SETUP_TEXT: { [K in keyof Params]: Record<DisplayLanguage, (params: Params[K]) => string> } = {
  fileChange: {
    "zh-TW": ({ change, label, path, backup }) =>
      `${FILE_CHANGE_ZH[change]} ${label}：${path}${backup ? `（備份：${backup}）` : ""}`,
    "en-US": ({ change, label, path, backup }) =>
      `${FILE_CHANGE_EN[change]} ${label}: ${path}${backup ? ` (backup: ${backup})` : ""}`,
  },
  shimNotAbsolute: {
    "zh-TW": () => "launcher-shim-not-absolute：launcher shim 路徑必須是絕對路徑；保留且拒絕修改。",
    "en-US": () =>
      "launcher-shim-not-absolute: the launcher shim path must be an absolute path; kept as is and not modified.",
  },
  shimNotDrivePath: {
    "zh-TW": () =>
      "launcher-shim-not-drive-path：launcher shim 路徑必須是 X:\\ 磁碟路徑，不接受 UNC 或裝置路徑；保留且拒絕修改。",
    "en-US": () =>
      "launcher-shim-not-drive-path: the launcher shim path must be an X:\\ drive path, UNC and device paths are not accepted; kept as is and not modified.",
  },
  shimUnsafeCharacters: {
    "zh-TW": () =>
      "launcher-shim-unsafe-characters：launcher shim 路徑含有會破壞或注入 hook 指令的字元；保留且拒絕修改。",
    "en-US": () =>
      "launcher-shim-unsafe-characters: the launcher shim path contains characters that would break or inject into the hook command; kept as is and not modified.",
  },
  shimNameInvalid: {
    "zh-TW": () =>
      "launcher-shim-name-invalid：launcher shim 檔名不是固定的 work-intelligence-launcher shim；保留且拒絕修改。",
    "en-US": () =>
      "launcher-shim-name-invalid: the launcher shim file name is not the fixed work-intelligence-launcher shim; kept as is and not modified.",
  },
  hookScriptNotDrivePath: {
    "zh-TW": ({ scriptPath }) =>
      `hook-script-not-drive-path：hook 指令稿路徑必須是 X:\\ 磁碟路徑，不接受 UNC 或裝置路徑（${scriptPath}）；保留且拒絕修改。`,
    "en-US": ({ scriptPath }) =>
      `hook-script-not-drive-path: the hook script path must be an X:\\ drive path, UNC and device paths are not accepted (${scriptPath}); kept as is and not modified.`,
  },
  hookScriptUnsafeCharacters: {
    "zh-TW": ({ scriptPath }) =>
      `hook-script-unsafe-characters：hook 指令稿路徑含有 $、反引號、%、雙引號（" 或 “ ” „）或控制字元，執行 hook 的 shell 會改寫路徑（${scriptPath}）；請把 WorkLog.Ai 移到名稱不含這些字元的資料夾，或改用桌面 App 安裝 Agent 連線；保留且拒絕修改。`,
    "en-US": ({ scriptPath }) =>
      `hook-script-unsafe-characters: the hook script path contains $, a backtick, %, a double quote (" or “ ” „) or a control character, and the shell that runs the hook would rewrite the path (${scriptPath}); move WorkLog.Ai into a folder whose name has none of these characters, or set up the Agent connection with the desktop App instead; kept as is and not modified.`,
  },
  adoptRequiresLauncher: {
    "zh-TW": () => "adopt-requires-launcher：改由桌面 App 管理只能搭配 launcher 目標；保留且拒絕修改。",
    "en-US": () =>
      "adopt-requires-launcher: handing over to the desktop App only works with a launcher target; kept as is and not modified.",
  },
  missingBuild: {
    "zh-TW": ({ relativePath }) => `缺少 ${relativePath}；請先執行 pnpm build，再重新預覽。`,
    "en-US": ({ relativePath }) => `${relativePath} is missing; run pnpm build first, then preview again.`,
  },
  locationMoved: {
    "zh-TW": ({ agent, from, to }) =>
      `上次設定 ${agent} 時寫在 ${from}，這裡看到的是 ${to}，所以這次不寫入。如果 ${agent} 仍使用 ${from}，不用處理；確定已改用 ${to} 時，才按「移除 Agent 設定」（或執行 pnpm setup:agents --uninstall），再按一次預覽。`,
    "en-US": ({ agent, from, to }) =>
      `The last setup wrote ${agent}'s settings in ${from}, and what is seen here is ${to}, so nothing is written this time. If ${agent} still uses ${from}, there is nothing to do. Only when you are sure it now uses ${to}, press "Remove Agent setup" (or run pnpm setup:agents --uninstall), then preview again.`,
  },
  claudeMcpLabel: { "zh-TW": () => "Claude MCP 註冊", "en-US": () => "Claude MCP registration" },
  codexMcpLabel: { "zh-TW": () => "Codex MCP 註冊", "en-US": () => "Codex MCP registration" },
  agentJsonLabel: { "zh-TW": () => "Agent JSON 設定", "en-US": () => "Agent JSON settings" },
  manifestLabel: {
    "zh-TW": () => "Work Intelligence 安裝紀錄",
    "en-US": () => "Work Intelligence install record",
  },
  claudeCompactHookLabel: {
    "zh-TW": () => "Claude SessionStart（compact）hook",
    "en-US": () => "Claude SessionStart (compact) hook",
  },
  codexCompactHookLabel: {
    "zh-TW": () => "Codex SessionStart（compact）hook",
    "en-US": () => "Codex SessionStart (compact) hook",
  },
  pluginStopped: {
    "zh-TW": ({ commands, both }) =>
      `${both ? "plugin 和 App 的設定同時存在，工具或提醒會重複。" : ""}Work Intelligence 已停止提供 plugin，舊 plugin 不會再更新。請在終端機執行 ${commands}，再回到這裡按一次「預覽變更」，照預覽的內容套用。App 不會改動你的 plugin。`,
    "en-US": ({ commands, both }) =>
      `${both ? "Both the plugin and the App's settings are in place, so tools or reminders appear twice. " : ""}Work Intelligence no longer provides the plugin, and the old one gets no updates. Run ${commands} in a terminal, then come back and press "Preview changes" once more and apply what it shows. The App does not change your plugin.`,
  },
  pluginNotFound: {
    "zh-TW": ({ commands }) => `如果終端機說找不到這個 plugin，改執行 ${commands}。`,
    "en-US": ({ commands }) => `If the terminal says the plugin is not found, run ${commands} instead.`,
  },
  pluginTurnOff: {
    "zh-TW": ({ agent, path }) =>
      `${agent} 仍啟用已停止提供的 plugin，名稱含有不能直接貼到終端機的字元。請打開 ${path}，把它停用，再按一次預覽。`,
    "en-US": ({ agent, path }) =>
      `${agent} still has the discontinued plugin enabled, and its name has characters that cannot be pasted into a terminal as they are. Open ${path}, turn it off there, then preview again.`,
  },
  codexTrustAfterSwitch: {
    "zh-TW": () => "換過去後，請在 Codex 執行 /hooks 信任一次。",
    "en-US": () => "After switching, run /hooks in Codex and trust the hooks once.",
  },
  skillSourceMissing: {
    "zh-TW": ({ path }) => `找不到可安裝的 work-intelligence skill：${path}。`,
    "en-US": ({ path }) => `No work-intelligence skill to install was found: ${path}.`,
  },
  skillDiffers: {
    "zh-TW": ({ path }) => `${path} 已有不同內容；保留且拒絕覆寫。`,
    "en-US": ({ path }) => `${path} already has different content; kept as is and not overwritten.`,
  },
  codexHooksDisabled: {
    "zh-TW": () => "保留 ~/.codex/config.toml 的 [features].hooks=false；略過 Codex hooks 設定。",
    "en-US": () => "Keep [features].hooks=false in ~/.codex/config.toml; skip the Codex hooks settings.",
  },
  codexHooksUnknown: {
    "zh-TW": () => "無法安全判斷 Codex hooks 是否停用；保留設定並略過 Codex hooks。",
    "en-US": () =>
      "Whether Codex hooks are disabled cannot be told safely; the settings are kept and Codex hooks are skipped.",
  },
  installUpToDate: {
    "zh-TW": () => "Codex 與 Claude Code 的 MCP、skill 及可用 hooks 已符合設定；不需變更。",
    "en-US": () =>
      "The MCP, skill and available hooks of Codex and Claude Code already match the settings; no change is needed.",
  },
  uninstallNoRecord: {
    "zh-TW": () => "沒有 Work Intelligence 安裝紀錄；未移除任何設定。",
    "en-US": () => "There is no Work Intelligence install record; no setting was removed.",
  },
  uninstallModified: {
    "zh-TW": ({ path }) => `${path} 已在安裝後修改；保留且不解除安裝。`,
    "en-US": ({ path }) => `${path} was modified after the install; kept as is and not uninstalled.`,
  },
  unitLabel: {
    "zh-TW": ({ unit }) => UNIT_LABEL_ZH[unit],
    "en-US": ({ unit }) => UNIT_LABEL_EN[unit],
  },
  uninstallNothing: {
    "zh-TW": () => "沒有可安全移除的 Work Intelligence 設定。",
    "en-US": () => "There is no Work Intelligence setting that can be removed safely.",
  },
  skillFinding: {
    "zh-TW": ({ finding }) => SKILL_FINDING_ZH[finding],
    "en-US": ({ finding }) => SKILL_FINDING_EN[finding],
  },
  scriptNotAbsolute: {
    "zh-TW": () => "script 路徑不是絕對路徑，無法判斷 checkout 位置",
    "en-US": () => "the script path is not absolute, so the checkout location cannot be told",
  },
  scriptMismatch: {
    "zh-TW": ({ candidates }) => `script 路徑不是 ${candidates.join(" 或 ")}`,
    "en-US": ({ candidates }) => `the script path is not ${candidates.join(" or ")}`,
  },
  pnpmArgumentNotText: {
    "zh-TW": () => "pnpm 的參數不是文字",
    "en-US": () => "a pnpm argument is not text",
  },
  pnpmDirectoryIncomplete: {
    "zh-TW": () => "pnpm 的目錄參數不完整",
    "en-US": () => "the pnpm directory argument is incomplete",
  },
  pnpmNotPlainStart: {
    "zh-TW": () => "pnpm 的參數不是單純的 start:mcp 啟動形式",
    "en-US": () => "the pnpm arguments are not the plain start:mcp launch form",
  },
  pnpmNoStartScript: {
    "zh-TW": () => "pnpm 沒有執行 start:mcp",
    "en-US": () => "pnpm does not run start:mcp",
  },
  cwdNotText: { "zh-TW": () => "cwd 不是文字路徑", "en-US": () => "cwd is not a text path" },
  pnpmDirectoryNotAbsolute: {
    "zh-TW": () => "pnpm 的目錄不是絕對路徑，無法判斷 checkout 位置",
    "en-US": () => "the pnpm directory is not absolute, so the checkout location cannot be told",
  },
  notCommandForm: {
    "zh-TW": () => "不是 command 形式的 MCP 註冊",
    "en-US": () => "not a command-form MCP registration",
  },
  commandNotNodeOrPnpm: {
    "zh-TW": () => "command 不是 node 或 pnpm",
    "en-US": () => "command is not node or pnpm",
  },
  argsNotSingleScript: {
    "zh-TW": () => "args 不是單一 script 路徑",
    "en-US": () => "args is not a single script path",
  },
  envUnsupported: { "zh-TW": () => "env 結構不受支援", "en-US": () => "the env structure is not supported" },
  envSelectsLocation: {
    "zh-TW": ({ names }) => `env 設定了 ${names.join("、")}，資料庫位置不由 App 決定`,
    "en-US": ({ names }) => `env sets ${names.join(", ")}, so the App does not decide the database location`,
  },
  databaseNotRegularPath: {
    "zh-TW": ({ variable }) => `${variable} 不是一般檔案路徑`,
    "en-US": ({ variable }) => `${variable} is not an ordinary file path`,
  },
  hookNotNodeRun: {
    "zh-TW": () => "指令不是以 node 執行 hook script",
    "en-US": () => "the command does not run the hook script with node",
  },
  hookNotPlainNode: {
    "zh-TW": () => "指令不是單純的 node [選項] <script> 形式",
    "en-US": () => "the command is not the plain node [options] <script> form",
  },
  hookUnparsable: { "zh-TW": () => "指令無法解析", "en-US": () => "the command cannot be parsed" },
  hookNotNodeScriptForm: {
    "zh-TW": () => "指令不是 node <script> 形式",
    "en-US": () => "the command is not the node <script> form",
  },
  eventNotManaged: {
    "zh-TW": ({ event }) => `事件 ${event} 不在 setup 管理的 hook 範圍`,
    "en-US": ({ event }) => `the event ${event} is outside the hooks that setup manages`,
  },
  multipleFinalizeHooks: {
    "zh-TW": () => "同一個事件有多個 finalize hook，無法判斷要改寫哪一個",
    "en-US": () => "one event has several finalize hooks, so which one to rewrite cannot be told",
  },
  tomlNotPlainTable: {
    "zh-TW": () => "config.toml 不是單純的 [mcp_servers.work-intelligence] 表格形式",
    "en-US": () => "config.toml is not the plain [mcp_servers.work-intelligence] table form",
  },
  tomlCommandArgsUnsafe: {
    "zh-TW": () => "command 或 args 不是可安全改寫的單純寫法",
    "en-US": () => "command or args is not written plainly enough to rewrite safely",
  },
  tomlCwdUnsafe: {
    "zh-TW": () => "cwd 不是可安全改寫的單純寫法",
    "en-US": () => "cwd is not written plainly enough to rewrite safely",
  },
  tomlDatabaseUnsafe: {
    "zh-TW": ({ variable }) => `${variable} 不是可安全改寫的單純寫法`,
    "en-US": ({ variable }) => `${variable} is not written plainly enough to rewrite safely`,
  },
  tomlEnvUnsafe: {
    "zh-TW": ({ variable }) => `env 不是可安全補上 ${variable} 的單純寫法`,
    "en-US": ({ variable }) => `env is not written plainly enough to add ${variable} safely`,
  },
  adoptLabel: {
    "zh-TW": ({ label, location }) => `${label}（${location}）`,
    "en-US": ({ label, location }) => `${label} (${location})`,
  },
  adoptUnsafeRewrite: {
    "zh-TW": ({ label, reason }) =>
      `${label}：無法安全改寫既有的 checkout 註冊（${reason ?? "未知形式"}）；保留且拒絕修改。`,
    "en-US": ({ label, reason }) =>
      `${label}: the existing checkout registration cannot be rewritten safely (${reason ?? "unknown form"}); kept as is and not modified.`,
  },
  adoptOutsideList: {
    "zh-TW": ({ label, root }) => `${label}：指向的 checkout ${root} 不在改由桌面 App 管理的清單內；保留且拒絕修改。`,
    "en-US": ({ label, root }) =>
      `${label}: the checkout ${root} it points to is not on the list of checkouts to hand over to the desktop App; kept as is and not modified.`,
  },
  adoptOtherDatabase: {
    "zh-TW": ({ label, database }) =>
      `${label}：使用的資料庫（${database ?? "未知"}）不是 App 目前的資料庫；改由 App 管理會讓這個 Agent 寫入兩份資料庫，保留且拒絕修改。`,
    "en-US": ({ label, database }) =>
      `${label}: the database it uses (${database ?? "unknown"}) is not the App's current database; handing it over to the App would make this Agent write to two databases, so it is kept as is and not modified.`,
  },
  adoptAgentOtherDatabase: {
    "zh-TW": ({ label }) =>
      `${label}：這個 Agent 的另一個 checkout 項目使用的不是 App 目前的資料庫；整個 Agent 都不改由 App 管理，保留且拒絕修改。`,
    "en-US": ({ label }) =>
      `${label}: another checkout entry of this Agent does not use the App's current database; no part of this Agent is handed over to the App, so it is kept as is and not modified.`,
  },
  adoptedRegistration: {
    "zh-TW": ({ label, location, root, note }) => {
      const database = {
        "same-as-app": `；資料庫 ${note?.database} 與 App 相同，之後跟隨 App`,
        kept: `；資料庫維持 ${note?.database}`,
        "app-later": `；之後使用 App 的資料庫（原為 ${note?.database}，除非 Agent 的環境另有設定）`,
      };
      return `改由桌面 App 管理 ${label}：${location}（原指向 checkout：${root}）${note ? database[note.kind] : ""}。`;
    },
    "en-US": ({ label, location, root, note }) => {
      const database = {
        "same-as-app": `; the database ${note?.database} is the same as the App's and follows the App from now on`,
        kept: `; the database stays ${note?.database}`,
        "app-later": `; from now on it uses the App's database (previously ${note?.database}, unless the Agent's environment sets another)`,
      };
      return `Hand over ${label} to the desktop App: ${location} (previously pointing to the checkout: ${root})${note ? database[note.kind] : ""}.`;
    },
  },
  databaseUnsetFollowsApp: {
    "zh-TW": ({ label, variable }) => `${label} 原未設定 ${variable}，使用的就是 App 的資料庫，之後跟隨 App 的資料庫。`,
    "en-US": ({ label, variable }) =>
      `${label} did not set ${variable}, so it already uses the App's database and follows the App's database from now on.`,
  },
  databaseRemovedFollowsApp: {
    "zh-TW": ({ label, variable }) => `${label} 的 ${variable} 原指向 App 的資料庫，已移除，之後跟隨 App 的資料庫。`,
    "en-US": ({ label, variable }) =>
      `${variable} of ${label} pointed to the App's database and has been removed; it follows the App's database from now on.`,
  },
  databaseUnsetWritten: {
    "zh-TW": ({ label, variable, path }) =>
      `${label} 原未設定 ${variable}（使用 checkout 內的資料庫），已寫入絕對路徑「${path}」，實際使用的資料庫不變。`,
    "en-US": ({ label, variable, path }) =>
      `${label} did not set ${variable} (it used the database inside the checkout); the absolute path "${path}" has been written, and the database actually in use is unchanged.`,
  },
  databaseRelativeRewritten: {
    "zh-TW": ({ label, variable, from, to }) =>
      `${label} 的 ${variable} 原為相對路徑「${from}」，已依 checkout 改寫為絕對路徑「${to}」，實際使用的資料庫不變。`,
    "en-US": ({ label, variable, from, to }) =>
      `${variable} of ${label} was the relative path "${from}"; it has been rewritten to the absolute path "${to}" based on the checkout, and the database actually in use is unchanged.`,
  },
  removedDuplicateHook: {
    "zh-TW": ({ label, location, root }) =>
      `移除重複的舊 ${label}：${location}（指向 checkout：${root}；App 的 hook 已在同一個事件，保留）。`,
    "en-US": ({ label, location, root }) =>
      `Remove the duplicate old ${label}: ${location} (pointing to the checkout: ${root}; the App's hook is already on the same event and is kept).`,
  },
  tomlDatabaseRemoveUnsafe: {
    "zh-TW": ({ label, location, variable }) =>
      `${label}（${location}）：${variable} 不是可安全移除的單純寫法；保留且拒絕修改。`,
    "en-US": ({ label, location, variable }) =>
      `${label} (${location}): ${variable} is not written plainly enough to remove safely; kept as is and not modified.`,
  },
  tomlRewriteMismatch: {
    "zh-TW": ({ label, location }) => `${label}（${location}）：改寫後的內容與預期不符；保留且拒絕修改。`,
    "en-US": ({ label, location }) =>
      `${label} (${location}): the rewritten content does not match what was expected; kept as is and not modified.`,
  },
  codexUnparseable: {
    "zh-TW": ({ server }) => `Codex config.toml 無法解析，無法確認 ${server}；保留且拒絕修改。`,
    "en-US": ({ server }) =>
      `Codex config.toml cannot be parsed, so ${server} cannot be checked; kept as is and not modified.`,
  },
  codexUnparseableKept: {
    "zh-TW": ({ server }) => `Codex config.toml 無法解析，無法確認 ${server}；保留且不解除安裝。`,
    "en-US": ({ server }) =>
      `Codex config.toml cannot be parsed, so ${server} cannot be checked; kept as is and not uninstalled.`,
  },
  codexNotTable: {
    "zh-TW": ({ server }) => `Codex config.toml 的 ${server} 不是表格；保留且拒絕修改。`,
    "en-US": ({ server }) => `${server} in Codex config.toml is not a table; kept as is and not modified.`,
  },
  codexNotTableKept: {
    "zh-TW": ({ server }) => `Codex config.toml 的 ${server} 不是表格；保留且不解除安裝。`,
    "en-US": ({ server }) => `${server} in Codex config.toml is not a table; kept as is and not uninstalled.`,
  },
  codexUnsafeWrite: {
    "zh-TW": ({ server }) => `Codex config.toml 的 ${server} 寫法無法安全改寫；保留且拒絕修改。`,
    "en-US": ({ server }) =>
      `The way ${server} is written in Codex config.toml cannot be rewritten safely; kept as is and not modified.`,
  },
  codexUnsafeRemove: {
    "zh-TW": ({ server }) => `Codex config.toml 的 ${server} 寫法無法安全移除；保留且不解除安裝。`,
    "en-US": ({ server }) =>
      `The way ${server} is written in Codex config.toml cannot be removed safely; kept as is and not uninstalled.`,
  },
  codexUrlTransport: {
    "zh-TW": ({ server }) =>
      `Codex config.toml 的 ${server} 用 url 連線，不是 App 設定的 command 與 args；保留且拒絕覆寫。`,
    "en-US": ({ server }) =>
      `${server} in Codex config.toml connects by url, not by the command and args that the App sets; kept as is and not overwritten.`,
  },
  codexKeepLauncher: {
    "zh-TW": () => "保留既有 Codex MCP 註冊：已指向這個 Work Intelligence，不修改。",
    "en-US": () =>
      "Keep the existing Codex MCP registration: it already points to this Work Intelligence and is not changed.",
  },
  codexUpgradedDirect: {
    "zh-TW": () => "更新既有 Codex MCP 註冊：改用 MCP launcher，建置更新後不必重新連線；其餘自訂設定保留。",
    "en-US": () =>
      "Update the existing Codex MCP registration: switch to the MCP launcher, so no reconnect is needed after a build update; other custom settings are kept.",
  },
  codexDroppedRecordedDatabase: {
    "zh-TW": ({ server, variable }) =>
      `移除 Codex config.toml 的 ${server}.env.${variable}：安裝紀錄顯示這個值是 App 先前寫入的，之後跟隨 App 目前的資料庫。`,
    "en-US": ({ server, variable }) =>
      `Remove ${server}.env.${variable} from Codex config.toml: the install record shows that the App wrote this value earlier; it follows the App's current database from now on.`,
  },
  droppedAppDatabase: {
    "zh-TW": ({ path, server, variable }) =>
      `移除 ${path} 的 ${server}.env.${variable}：值就是 App 目前的資料庫，之後跟隨 App 的資料庫。`,
    "en-US": ({ path, server, variable }) =>
      `Remove ${server}.env.${variable} from ${path}: the value is the App's current database; it follows the App's database from now on.`,
  },
  codexUnsafeDatabaseRemove: {
    "zh-TW": ({ server, variable }) =>
      `Codex config.toml 的 ${server}.env.${variable} 是 App 的資料庫，但寫法無法安全移除；保留且拒絕修改。`,
    "en-US": ({ server, variable }) =>
      `${server}.env.${variable} in Codex config.toml is the App's database, but the way it is written cannot be removed safely; kept as is and not modified.`,
  },
  codexKeepDirect: {
    "zh-TW": () =>
      "保留既有 Codex MCP 註冊：直接執行 server，無法安全改寫；建置更新後需重新連線，可手動把 args 改成 apps/mcp/dist/launcher.js。",
    "en-US": () =>
      "Keep the existing Codex MCP registration: it runs the server directly and cannot be rewritten safely; you need to reconnect after a build update, or change args to apps/mcp/dist/launcher.js by hand.",
  },
  otherDatabase: {
    "zh-TW": ({ path, keys }) =>
      `${path} 的 ${keys.join("、")} 讓 MCP 不使用 App 的資料庫，hooks 仍用 App 的資料庫；保留且拒絕覆寫。`,
    "en-US": ({ path, keys }) =>
      `${keys.join(", ")} in ${path} makes MCP not use the App's database, while the hooks still use the App's database; kept as is and not overwritten.`,
  },
  codexHandWritten: {
    "zh-TW": ({ server, differs, missing }) => {
      const parts = [
        ...(differs.length ? [`${differs.join("、")} 與 App 的設定不同`] : []),
        ...(missing.length ? [`缺少 ${missing.join("、")}`] : []),
      ];
      return `Codex config.toml 已有手動寫的 ${server}，其中 ${parts.join("，")}；保留且拒絕覆寫。`;
    },
    "en-US": ({ server, differs, missing }) => {
      const parts = [
        ...(differs.length ? [`${differs.join(", ")} differs from the App's setting`] : []),
        ...(missing.length ? [`${missing.join(", ")} is missing`] : []),
      ];
      return `Codex config.toml already has a hand-written ${server}, in which ${parts.join(" and ")}; kept as is and not overwritten.`;
    },
  },
  codexKeysChanged: {
    "zh-TW": ({ keys }) => `Codex config.toml 的 ${keys.join("、")} 已在設定後被修改；保留且拒絕覆寫。`,
    "en-US": ({ keys }) =>
      `${keys.join(", ")} in Codex config.toml was modified after setup; kept as is and not overwritten.`,
  },
  codexKeysChangedKept: {
    "zh-TW": ({ keys }) => `Codex config.toml 的 ${keys.join("、")} 已在設定後被修改；保留且不解除安裝。`,
    "en-US": ({ keys }) =>
      `${keys.join(", ")} in Codex config.toml was modified after setup; kept as is and not uninstalled.`,
  },
  folderNotWritable: {
    "zh-TW": ({ path }) =>
      `資料夾 ${path} 無法寫入；其中的項目保留原樣。請開放寫入權限；如果它是指向不存在位置的連結，請修好或移除它。`,
    "en-US": ({ path }) =>
      `The folder ${path} cannot be written, so what is in it is kept as is. Allow writing to it; if it is a link that leads nowhere, repair or remove it.`,
  },
  unitTooDeep: {
    "zh-TW": ({ unit }) => `${unit} 的設定檔巢狀太深或內容太大，無法安全改寫，這次沒有變更。`,
    "en-US": ({ unit }) =>
      `The settings files of ${unit} are nested too deeply or are too large to rewrite safely; nothing was changed this time.`,
  },
  lossyEncoding: {
    "zh-TW": ({ path }) => `${path} 含有不是 UTF-8 的位元組，改寫會讓它們失真；整個檔案保留原樣。請改存成 UTF-8。`,
    "en-US": ({ path }) =>
      `${path} holds bytes that are not UTF-8, which rewriting would damage, so the file is kept as is. Save it as UTF-8.`,
  },
  lossyDuplicateKey: {
    "zh-TW": ({ path }) => `${path} 有重複的鍵，改寫只會留下最後一個；整個檔案保留原樣。請先移除重複的鍵。`,
    "en-US": ({ path }) =>
      `${path} has the same key twice, and rewriting would keep only the last one, so the file is kept as is. Remove the duplicate first.`,
  },
  lossyNumber: {
    "zh-TW": ({ path }) =>
      `${path} 裡有一個數字，改寫後會和原本寫的不一樣（例如太大或位數太多），整個檔案保留原樣。可以移除或改短那個數字；使用這個檔案的程式接受字串時，也可以改成字串。`,
    "en-US": ({ path }) =>
      `${path} holds a number that rewriting would change (for example too large, or with too many digits), so the file is kept as is. Remove or shorten that number; if the program that reads the file accepts a string there, you can make it one.`,
  },
  fileNotJsonObject: {
    "zh-TW": ({ path }) => `${path} 不是受支援的 JSON object，保留且拒絕修改。`,
    "en-US": ({ path }) => `${path} is not a supported JSON object, so it is kept as is and not modified.`,
  },
  settingUnsupported: {
    "zh-TW": ({ label }) => `${label} 的設定結構不受支援，保留且拒絕修改。`,
    "en-US": ({ label }) =>
      `The settings structure of ${label} is not supported, so it is kept as is and not modified.`,
  },
  keptExisting: {
    "zh-TW": ({ label }) => `保留既有 ${label}：已指向這個 Work Intelligence，不修改。`,
    "en-US": ({ label }) =>
      `Keep the existing ${label}: it already points to this Work Intelligence and is not changed.`,
  },
  upgradedExisting: {
    "zh-TW": ({ label }) => `更新既有 ${label}：改用 MCP launcher，建置更新後不必重新連線；其餘自訂設定保留。`,
    "en-US": ({ label }) =>
      `Update the existing ${label}: switch to the MCP launcher, so no reconnect is needed after a build update; other custom settings are kept.`,
  },
  settingDiffers: {
    "zh-TW": ({ label }) => `${label} 已有不同設定，保留且拒絕覆寫。`,
    "en-US": ({ label }) => `${label} already has different settings, so it is kept as is and not overwritten.`,
  },
  notArray: {
    "zh-TW": ({ label }) => `${label} 不是陣列，保留且拒絕修改。`,
    "en-US": ({ label }) => `${label} is not an array, so it is kept as is and not modified.`,
  },
  hookModifiedNoDuplicate: {
    "zh-TW": ({ label }) => `${label} 已在安裝後修改；保留現有 hook 並拒絕新增重複項目。`,
    "en-US": ({ label }) =>
      `${label} was modified after the install; the current hook is kept and no duplicate entry is added.`,
  },
  upgradedMatcher: {
    "zh-TW": ({ label }) => `更新既有 ${label} 的 matcher，其餘自訂設定保留。`,
    "en-US": ({ label }) => `Update the matcher of the existing ${label}; other custom settings are kept.`,
  },
  similarCustom: {
    "zh-TW": ({ label }) => `${label} 有已自訂的相似設定，保留且拒絕新增重複項目。`,
    "en-US": ({ label }) =>
      `${label} has a similar customized setting, so it is kept as is and no duplicate entry is added.`,
  },
  similarElsewhere: {
    "zh-TW": ({ label, path, location }) =>
      `${label}：${path} 裡已經有一個指向另一個位置（${location}）的提醒，保留且拒絕新增重複項目。那個位置不再使用時，刪掉該 hook 後再執行一次。`,
    "en-US": ({ label, path, location }) =>
      `${label}: ${path} already has a reminder that points at another place (${location}), so it is kept and no duplicate entry is added. If that place is no longer used, delete that hook and run this again.`,
  },
  bothPlaces: {
    "zh-TW": ({ label, path, location }) =>
      `${label}：${path} 裡同時有指向這次位置和另一個位置（${location}）的提醒，兩個都保留不動。另一個位置不再使用時，刪掉指向它的 hook 後再執行一次。`,
    "en-US": ({ label, path, location }) =>
      `${label}: ${path} has reminders for both this place and another one (${location}), and both are left as they are. If the other place is no longer used, delete the hook that points at it and run this again.`,
  },
  matcherKept: {
    "zh-TW": ({ label, path, matcher }) =>
      `${label}：matcher 被改過，這個 hook 不會在該觸發的時候執行；matcher 保留不動。要讓它觸發，把 ${path} 裡這個 hook 的 matcher 改成 ${matcher}。`,
    "en-US": ({ label, path, matcher }) =>
      `${label}: the matcher was changed, so this hook does not run when it should; the matcher is left as it is. To make it run, set the matcher of this hook in ${path} to ${matcher}.`,
  },
  added: { "zh-TW": ({ label }) => `加入 ${label}。`, "en-US": ({ label }) => `Add ${label}.` },
  removeChanged: {
    "zh-TW": ({ label }) => `${label} 已在安裝後變更；保留現有設定與安裝紀錄。`,
    "en-US": ({ label }) =>
      `${label} was changed after the install; the current settings and the install record are kept.`,
  },
  removeArrayChanged: {
    "zh-TW": ({ label }) => `${label} 的陣列結構已變更；保留現有設定與安裝紀錄。`,
    "en-US": ({ label }) =>
      `The array structure of ${label} was changed; the current settings and the install record are kept.`,
  },
  removeHookModified: {
    "zh-TW": ({ label }) => `${label} 已在安裝後修改；保留該 hook 與安裝紀錄。`,
    "en-US": ({ label }) => `${label} was modified after the install; that hook and the install record are kept.`,
  },
  manifestFormat: {
    "zh-TW": () => "Work Intelligence 安裝紀錄格式不受支援；保留且拒絕修改。",
    "en-US": () => "The format of the Work Intelligence install record is not supported; kept as is and not modified.",
  },
  manifestUnknownItem: {
    "zh-TW": () => "Work Intelligence 安裝紀錄有未知項目；保留且拒絕修改。",
    "en-US": () => "The Work Intelligence install record has an unknown entry; kept as is and not modified.",
  },
  manifestCodexUnreadable: {
    "zh-TW": () => "Work Intelligence 安裝紀錄的 Codex MCP 項目無法讀取；保留且拒絕修改。",
    "en-US": () =>
      "The Codex MCP entry of the Work Intelligence install record cannot be read; kept as is and not modified.",
  },
  manifestDuplicate: {
    "zh-TW": () => "Work Intelligence 安裝紀錄有重複項目；保留且拒絕修改。",
    "en-US": () => "The Work Intelligence install record has duplicate entries; kept as is and not modified.",
  },
  manifestNotJson: {
    "zh-TW": () => "Work Intelligence 安裝紀錄不是有效 JSON；保留且拒絕修改。",
    "en-US": () => "The Work Intelligence install record is not valid JSON; kept as is and not modified.",
  },
  fileNotRegular: {
    "zh-TW": ({ path }) => `${path} 不是一般檔案，保留且拒絕修改。`,
    "en-US": ({ path }) => `${path} is not a regular file, so it is kept as is and not modified.`,
  },
  fileUnreadable: {
    "zh-TW": ({ path }) => `無法讀取 ${path}，保留且拒絕修改。`,
    "en-US": ({ path }) => `${path} cannot be read, so it is kept as is and not modified.`,
  },
  unsafeRead: {
    "zh-TW": ({ path }) => `套用前無法安全讀取 ${path}。`,
    "en-US": ({ path }) => `${path} cannot be read safely before applying.`,
  },
  changedSincePreview: {
    "zh-TW": ({ path }) => `${path} 在預覽後已變更；沒有寫入，請重新預覽。`,
    "en-US": ({ path }) => `${path} changed after the preview; nothing was written, preview again.`,
  },
  backupExists: {
    "zh-TW": ({ path }) => `備份目標已存在：${path}。`,
    "en-US": ({ path }) => `The backup target already exists: ${path}.`,
  },
  applyFailed: { "zh-TW": () => "無法完成 Agent 設定。", "en-US": () => "Agent setup could not be completed." },
  rollbackFailed: {
    "zh-TW": ({ parts }) => parts.join("；rollback 失敗："),
    "en-US": ({ parts }) => parts.join("; rollback failed: "),
  },
  diffTooLarge: {
    "zh-TW": () => "檔案過大，無法顯示差異",
    "en-US": () => "The file is too large to show the difference",
  },
};

export function agentSkillFindingText(reason: AgentSkillReason, language: DisplayLanguage): string {
  return SETUP_TEXT.skillFinding[language]({ finding: reason });
}
