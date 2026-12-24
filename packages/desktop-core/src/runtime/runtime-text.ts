import type { DisplayLanguage } from "../../../../plugins/work-intelligence/scripts/display-language.mjs";

/** A sentence whose language is chosen where it is shown. */
export type LocalizedText = (language: DisplayLanguage) => string;

type TextTable = Record<string, Record<DisplayLanguage, (...params: never[]) => string>>;

export const RUNTIME_TEXT = {
  errorFile: {
    "zh-TW": (file: string) => `檔案：${file}`,
    "en-US": (file: string) => `File: ${file}`,
  },
  errorExpected: {
    "zh-TW": (expected: string) => `預期：${expected}`,
    "en-US": (expected: string) => `Expected: ${expected}`,
  },
  errorActual: {
    "zh-TW": (actual: string) => `實際：${actual}`,
    "en-US": (actual: string) => `Actual: ${actual}`,
  },
  repairHint: {
    "zh-TW": () => "請從 App 重新安裝 runtime。",
    "en-US": () => "Reinstall the runtime from the App.",
  },
  errorSeparator: {
    "zh-TW": () => "；",
    "en-US": () => "; ",
  },

  bundleHashFormat: {
    "zh-TW": () => "App 內建的 runtime manifest 雜湊格式不正確",
    "en-US": () => "The runtime manifest hash built into the App has the wrong format",
  },
  bundlePointerUnreadable: {
    "zh-TW": () => "找不到或無法讀取隨 App 附的 runtime 指標",
    "en-US": () => "The runtime pointer bundled with the App is missing or cannot be read",
  },
  bundleManifestUnreadable: {
    "zh-TW": () => "找不到或無法讀取隨 App 附的 runtime manifest",
    "en-US": () => "The runtime manifest bundled with the App is missing or cannot be read",
  },
  bundleManifestDiffers: {
    "zh-TW": () => "隨 App 附的 runtime manifest 與建置時記錄的不同",
    "en-US": () => "The bundled runtime manifest differs from the one recorded at build time",
  },
  bundleManifestFormat: {
    "zh-TW": () => "隨 App 附的 runtime manifest 格式不正確",
    "en-US": () => "The bundled runtime manifest has the wrong format",
  },
  bundleManifestId: {
    "zh-TW": () => "隨 App 附的 manifest 的 runtimeId 與指標不同",
    "en-US": () => "The runtimeId in the bundled manifest differs from the pointer",
  },
  bundleKind: {
    "zh-TW": () => "隨 App 附的 runtime 種類不允許",
    "en-US": () => "The kind of the bundled runtime is not allowed",
  },
  runtimeInUse: {
    "zh-TW": () => "runtime 目錄正被執行中的程序使用",
    "en-US": () => "The runtime directory is in use by a running process",
  },
  quarantineFailed: {
    "zh-TW": () => "無法移開損壞的 runtime 目錄",
    "en-US": () => "Cannot move the damaged runtime directory aside",
  },
  bundleSpecialFile: {
    "zh-TW": () => "隨 App 附的 runtime 內有特殊檔案",
    "en-US": () => "The bundled runtime contains a special file",
  },
  bundleUnexpectedFile: {
    "zh-TW": () => "隨 App 附的 runtime 內有 manifest 未列出或大小不符的檔案",
    "en-US": () => "The bundled runtime has a file that the manifest does not list or whose size differs",
  },
  bundleMissingFile: {
    "zh-TW": () => "隨 App 附的 runtime 缺少 manifest 列出的檔案",
    "en-US": () => "The bundled runtime lacks a file that the manifest lists",
  },
  copyFailed: {
    "zh-TW": () => "無法把 runtime 複製到安裝目錄",
    "en-US": () => "Cannot copy the runtime into the install directory",
  },
  installIncomplete: {
    "zh-TW": () => "無法完成 runtime 安裝",
    "en-US": () => "Cannot complete the runtime installation",
  },
  shimWriteFailed: {
    "zh-TW": () => "無法寫入 launcher shim",
    "en-US": () => "Cannot write the launcher shim",
  },

  installSpecialFile: {
    "zh-TW": () => "要安裝的目錄內有特殊檔案",
    "en-US": () => "The directory to install contains a special file",
  },
  alreadyInstalled: {
    "zh-TW": () => "這個 runtime id 已安裝；runtime 不可覆寫，請使用新的 id",
    "en-US": () => "This runtime id is already installed; a runtime cannot be overwritten, so use a new id",
  },

  launchFileLines: {
    "zh-TW": (file: string) => `${file} 必須恰好一行 executable 路徑`,
    "en-US": (file: string) => `${file} must be exactly one line with the executable path`,
  },
  pointerContent: {
    "zh-TW": () => "current 的內容不是合法的 runtime id",
    "en-US": () => "The content of current is not a valid runtime id",
  },
  pointerExpected: {
    "zh-TW": () => "單行，符合 [A-Za-z0-9][A-Za-z0-9._-]{0,127}",
    "en-US": () => "a single line matching [A-Za-z0-9][A-Za-z0-9._-]{0,127}",
  },
  fileNotFound: {
    "zh-TW": (name: string) => `找不到 ${name}`,
    "en-US": (name: string) => `${name} was not found`,
  },
  fileUnreadable: {
    "zh-TW": (name: string) => `無法讀取 ${name}`,
    "en-US": (name: string) => `Cannot read ${name}`,
  },
  runtimeIdCharacters: {
    "zh-TW": () => "runtime id 含有不允許的字元或長度不正確",
    "en-US": () => "The runtime id has characters that are not allowed or the wrong length",
  },
  launchExecutableDiffers: {
    "zh-TW": (file: string) => `${file} 與 manifest 的 executable 不同`,
    "en-US": (file: string) => `${file} differs from the executable in the manifest`,
  },
  wrongExecutable: {
    "zh-TW": () => "shim 啟動的不是 manifest 指定的 executable",
    "en-US": () => "The shim did not start the executable that the manifest names",
  },
  unresolved: {
    "zh-TW": () => "(無法解析)",
    "en-US": () => "(cannot be resolved)",
  },
  pointerMovedWarning: {
    "zh-TW": (pointed: string, runtimeId: string) =>
      `警告：current 指向 ${pointed}，這個 launcher 屬於 ${runtimeId}（可能正在更新切換），仍照此 runtime 執行。\n`,
    "en-US": (pointed: string, runtimeId: string) =>
      `Warning: current points to ${pointed} and this launcher belongs to ${runtimeId} (an update may be switching); it still runs with this runtime.\n`,
  },

  actionNotAllowed: {
    "zh-TW": () => "不允許的 action",
    "en-US": () => "This action is not allowed",
  },
  allowedActions: {
    "zh-TW": () => "mcp、serve 或 *-finalize-reminder",
    "en-US": () => "mcp, serve or *-finalize-reminder",
  },
  actionNotProvided: {
    "zh-TW": () => "這個 runtime 沒有提供該 action",
    "en-US": () => "This runtime does not provide that action",
  },
  actionList: {
    "zh-TW": (actions: readonly string[]) => actions.join("、"),
    "en-US": (actions: readonly string[]) => actions.join(", "),
  },
  kindCannotLaunch: {
    "zh-TW": () => "這個 runtime 的類型不能啟動此程序",
    "en-US": () => "A runtime of this kind cannot start this process",
  },

  launcherOutsideRoot: {
    "zh-TW": () => "launcher 不在 <root>/runtimes/<id>/ 之內",
    "en-US": () => "The launcher is not inside <root>/runtimes/<id>/",
  },
  desktopSettingsUnusable: {
    "zh-TW": (reason: string) =>
      `桌面 App 的設定無法使用（${reason}），為避免寫入另一個資料庫，Agent 未啟動。請在 App 修復設定。\n`,
    "en-US": (reason: string) =>
      `The desktop App settings cannot be used (${reason}). The Agent was not started, to avoid writing to another database. Repair the settings in the App.\n`,
  },
  leaseFailed: {
    "zh-TW": (code: string) => `無法記錄這個程序正在使用 runtime（${code}），不影響這次執行。\n`,
    "en-US": (code: string) =>
      `Cannot record that this process is using the runtime (${code}); this run is not affected.\n`,
  },
  launcherUsage: {
    "zh-TW": (flag: string) => `用法：launcher <action> [參數…]，或 launcher ${flag}\n`,
    "en-US": (flag: string) => `Usage: launcher <action> [arguments…], or launcher ${flag}\n`,
  },
  hookReleased: {
    "zh-TW": () => "hook 已放行，不會阻擋 Agent。\n",
    "en-US": () => "The hook was let through and does not block the Agent.\n",
  },

  pointerNotFile: {
    "zh-TW": () => "current 不是單行的一般檔案",
    "en-US": () => "current is not a single-line regular file",
  },
  pointerMissing: {
    "zh-TW": () => "找不到 current，尚未安裝或啟用任何 runtime",
    "en-US": () => "current was not found; no runtime has been installed or activated",
  },

  manifestFormat: {
    "zh-TW": () => "runtime manifest 格式不正確",
    "en-US": () => "The runtime manifest has the wrong format",
  },
  manifestNotFile: {
    "zh-TW": () => "manifest 不是大小合理的一般檔案",
    "en-US": () => "The manifest is not a regular file of a reasonable size",
  },
  manifestMissing: {
    "zh-TW": () => "找不到 runtime manifest",
    "en-US": () => "The runtime manifest was not found",
  },
  manifestUnreadable: {
    "zh-TW": () => "無法讀取 runtime manifest",
    "en-US": () => "Cannot read the runtime manifest",
  },
  manifestNotJson: {
    "zh-TW": () => "runtime manifest 不是合法的 JSON",
    "en-US": () => "The runtime manifest is not valid JSON",
  },
  manifestDirectoryId: {
    "zh-TW": () => "manifest 的 runtimeId 與所在目錄不同",
    "en-US": () => "The runtimeId in the manifest differs from its directory",
  },
  launcherSymlink: {
    "zh-TW": () => "launcher 的 bin、leases、gc-state.json、runtimes 或 current 是符號連結",
    "en-US": () => "The launcher's bin, leases, gc-state.json, runtimes or current is a symbolic link",
  },
  launcherPermissions: {
    "zh-TW": () => "launcher 目錄的權限不安全",
    "en-US": () => "The permissions of the launcher directory are unsafe",
  },
  runtimeDirectoryMissing: {
    "zh-TW": () => "找不到 runtime 目錄",
    "en-US": () => "The runtime directory was not found",
  },
  runtimeDirectoryLink: {
    "zh-TW": () => "runtime 目錄是符號連結",
    "en-US": () => "The runtime directory is a symbolic link",
  },
  runtimeSpecialFile: {
    "zh-TW": () => "runtime 內有特殊檔案（socket、FIFO 或裝置）",
    "en-US": () => "The runtime contains a special file (socket, FIFO or device)",
  },
  runtimeDirectoryPermissions: {
    "zh-TW": () => "runtime 目錄的權限不安全",
    "en-US": () => "The permissions of a runtime directory are unsafe",
  },
  unlistedSymlink: {
    "zh-TW": () => "runtime 內有 manifest 未列出的符號連結",
    "en-US": () => "The runtime has a symbolic link that the manifest does not list",
  },
  symlinkTargetDiffers: {
    "zh-TW": () => "符號連結的目標與 manifest 不符",
    "en-US": () => "A symbolic link target does not match the manifest",
  },
  unlistedFile: {
    "zh-TW": () => "runtime 內有 manifest 未列出的檔案",
    "en-US": () => "The runtime has a file that the manifest does not list",
  },
  filePermissions: {
    "zh-TW": () => "runtime 檔案的權限不安全",
    "en-US": () => "The permissions of a runtime file are unsafe",
  },
  listedSymlinkMissing: {
    "zh-TW": () => "manifest 列出的符號連結不存在",
    "en-US": () => "A symbolic link listed in the manifest does not exist",
  },
  listedFileMissing: {
    "zh-TW": () => "manifest 列出的檔案不存在",
    "en-US": () => "A file listed in the manifest does not exist",
  },
  fileSizeDiffers: {
    "zh-TW": () => "檔案大小與 manifest 不符",
    "en-US": () => "A file size does not match the manifest",
  },
  manifestPermissions: {
    "zh-TW": () => "manifest 的權限不安全",
    "en-US": () => "The permissions of the manifest are unsafe",
  },
  fileHashDiffers: {
    "zh-TW": () => "檔案內容與 manifest 的 SHA-256 不符",
    "en-US": () => "A file's content does not match the SHA-256 in the manifest",
  },
  symlinkUnresolvable: {
    "zh-TW": () => "符號連結無法解析到 runtime 內的檔案（懸空或循環）",
    "en-US": () => "A symbolic link does not resolve to a file inside the runtime (dangling or circular)",
  },
  symlinkEscapes: {
    "zh-TW": () => "符號連結（含連鎖）解析後離開了 runtime 目錄",
    "en-US": () => "A symbolic link (following the chain) leads outside the runtime directory",
  },

  worldWritable: {
    "zh-TW": (mode: string) => `可被任何使用者寫入（mode ${mode}）`,
    "en-US": (mode: string) => `writable by any user (mode ${mode})`,
  },
  otherOwner: {
    "zh-TW": (owner: number, user: number) => `擁有者是 uid ${owner}，不是目前使用者 uid ${user}`,
    "en-US": (owner: number, user: number) => `owned by uid ${owner}, not by the current user uid ${user}`,
  },
  aclMissing: {
    "zh-TW": () => "沒有存取控制清單（DACL 為空），任何人都能寫入",
    "en-US": () => "there is no access control list (empty DACL), so anyone can write",
  },
  aclOwner: {
    "zh-TW": (owner: string) => `擁有者是 ${owner}，不是目前使用者、SYSTEM、Administrators 或 TrustedInstaller`,
    "en-US": (owner: string) =>
      `owned by ${owner}, not by the current user, SYSTEM, Administrators or TrustedInstaller`,
  },
  aclWriter: {
    "zh-TW": (writer: string, rights: string) => `${writer} 擁有寫入權限（0x${rights}）`,
    "en-US": (writer: string, rights: string) => `${writer} has write access (0x${rights})`,
  },
  aclUnreadable: {
    "zh-TW": () => "無法讀取 Windows 存取控制清單（ACL），無法確認 runtime 安全；PowerShell 可能被原則封鎖",
    "en-US": () =>
      "Cannot read the Windows access control list (ACL), so the runtime cannot be confirmed safe; PowerShell may be blocked by policy",
  },
  aclUnsafe: {
    "zh-TW": () => "launcher 或 runtime 的 Windows 存取權限不安全",
    "en-US": () => "The Windows access permissions of the launcher or runtime are unsafe",
  },

  fileIsSymlink: {
    "zh-TW": () => "是符號連結",
    "en-US": () => " is a symbolic link",
  },
  fileNotRegular: {
    "zh-TW": () => "不是一般檔案",
    "en-US": () => " is not a regular file",
  },
  fileOtherUser: {
    "zh-TW": () => "屬於其他使用者",
    "en-US": () => " belongs to another user",
  },
  fileWorldWritable: {
    "zh-TW": () => "所有人都可寫入",
    "en-US": () => " is writable by everyone",
  },
  fileTooLarge: {
    "zh-TW": () => "過大",
    "en-US": () => " is too large",
  },
  pointerFileProblem: {
    "zh-TW": (problem: string) => `指標檔${problem}`,
    "en-US": (problem: string) => `the pointer file${problem}`,
  },
  settingsFileProblem: {
    "zh-TW": (problem: string) => `設定檔${problem}`,
    "en-US": (problem: string) => `the settings file${problem}`,
  },
  settingsNotJson: {
    "zh-TW": () => "設定檔不是 JSON",
    "en-US": () => "the settings file is not JSON",
  },
  settingsNotObject: {
    "zh-TW": () => "設定檔不是物件",
    "en-US": () => "the settings file is not an object",
  },
  settingsVersion: {
    "zh-TW": () => "不支援的設定版本",
    "en-US": () => "unsupported settings version",
  },
  settingsDatabasePath: {
    "zh-TW": () => "設定檔沒有支援的絕對資料庫路徑（不支援網路共用與裝置路徑）",
    "en-US": () =>
      "the settings file has no supported absolute database path (network shares and device paths are not supported)",
  },
  pointerFileUnreadable: {
    "zh-TW": () => "指標檔無法讀取",
    "en-US": () => "the pointer file cannot be read",
  },
  pointerFileContent: {
    "zh-TW": () => "指標檔的內容不是支援的絕對路徑",
    "en-US": () => "the content of the pointer file is not a supported absolute path",
  },
  settingsFileUnreadable: {
    "zh-TW": () => "設定檔無法讀取",
    "en-US": () => "the settings file cannot be read",
  },

  shimReinstall: {
    "zh-TW": () => "請從 App 重新安裝 runtime。",
    "en-US": () => "Reinstall the runtime from the App.",
  },
  shimHookReleased: {
    "zh-TW": () => "hook 已放行，不會阻擋 Agent。",
    "en-US": () => "The hook was let through and does not block the Agent.",
  },
  shimNoRoot: {
    "zh-TW": () => "找不到 launcher 根目錄",
    "en-US": () => "The launcher root directory was not found",
  },
  shimEmpty: {
    "zh-TW": (file: string) => `找不到、讀不到或是空的 ${file}`,
    "en-US": (file: string) => `${file} is missing, unreadable or empty`,
  },
  shimNoFiles: {
    "zh-TW": (executable: string, launcher: string) => `找不到 ${executable} 或 ${launcher}`,
    "en-US": (executable: string, launcher: string) => `${executable} or ${launcher} was not found`,
  },
} satisfies TextTable;

export function localized<Key extends keyof typeof RUNTIME_TEXT>(
  key: Key,
  ...params: Parameters<(typeof RUNTIME_TEXT)[Key]["zh-TW"]>
): LocalizedText {
  return (language) => (RUNTIME_TEXT[key][language] as (...values: unknown[]) => string)(...params);
}
