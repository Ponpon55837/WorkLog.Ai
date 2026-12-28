import type { UserServiceStatus } from "@work-intelligence/core";
import type { TextTable } from "./text-table.js";

export const DOCTOR_TEXT = {
  hookTargetBoth: {
    "zh-TW": (script: string) => `指向桌面 App 啟動器或 ${script}`,
    "en-US": (script: string) => `pointing to the desktop App launcher or ${script}`,
  },
  hookTargetLauncher: {
    "zh-TW": () => "指向桌面 App 啟動器",
    "en-US": () => "pointing to the desktop App launcher",
  },
  hookTargetScript: {
    "zh-TW": (script: string) => `指向 ${script}`,
    "en-US": (script: string) => `pointing to ${script}`,
  },
  hookTargetOwn: {
    "zh-TW": () => "屬於 Work Intelligence",
    "en-US": () => "belonging to Work Intelligence",
  },
  targetLauncher: {
    "zh-TW": () => "桌面 App 的啟動器",
    "en-US": () => "the desktop App launcher",
  },
  targetCheckout: {
    "zh-TW": () => "checkout 的 dist 腳本",
    "en-US": () => "the checkout's dist scripts",
  },
  staleShim: {
    "zh-TW": () => "hook 指向的 App 啟動器已不存在，或不是目前這份 App 的啟動器。",
    "en-US": () => "The App launcher the hook points to no longer exists, or is not the launcher of this App.",
  },
  staleScript: {
    "zh-TW": () => "hook 指向的 dist 腳本已不存在；checkout 可能被移動或刪除，或尚未執行 pnpm build。",
    "en-US": () =>
      "The dist script the hook points to no longer exists; the checkout may have been moved or deleted, or pnpm build has not been run.",
  },
  // A launcher hook written in an old command form: neither setup:agents nor taking the entry over rewrites it,
  // the App does, so it has its own fix.
  staleShell: {
    "zh-TW": () => "hook 的指令格式已過期，在這台電腦上不會啟動。",
    "en-US": () => "The hook command uses an old format and does not start on this computer.",
  },
  staleShellFix: {
    "zh-TW": () =>
      "請到桌面 App 的 Agent 分頁預覽並套用。預覽沒有變更時（接手的項目），先按「移除 Agent 設定」再重新預覽並套用；預覽列出衝突時（手動寫的項目），刪掉該項目後再預覽並套用。",
    "en-US": () =>
      "Preview and apply on the Agents page of the desktop App. If the preview shows no changes (an entry the App took over), press “Remove Agent setup” first, then preview and apply again; if the preview lists conflicts (a hand-written entry), delete that entry, then preview and apply.",
  },
  staleConfig: {
    "zh-TW": () => "hook 的設定已過期，沒有符合目前的事件與 matcher。",
    "en-US": () => "The hook configuration is out of date and matches no current event and matcher.",
  },
  mcpRegistered: {
    "zh-TW": () => "全域設定已註冊 work-intelligence。",
    "en-US": () => "work-intelligence is registered in the global configuration.",
  },
  mcpDirect: {
    "zh-TW": () => "work-intelligence 直接執行 apps/mcp/dist/index.js；每次 pnpm build 後都要重新連線 MCP。",
    "en-US": () =>
      "work-intelligence runs apps/mcp/dist/index.js directly; MCP has to be reconnected after every pnpm build.",
  },
  mcpDirectFix: {
    "zh-TW": () => "執行 pnpm setup:agents 改用 apps/mcp/dist/launcher.js，之後的建置更新會自動切換，不必重新連線。",
    "en-US": () =>
      "Run pnpm setup:agents to switch to apps/mcp/dist/launcher.js; later build updates then take effect automatically, without reconnecting.",
  },
  mcpOther: {
    "zh-TW": () =>
      "work-intelligence 已登錄，但指令不是 Work Intelligence；它可能是舊設定、自訂指令，或指向已不存在的 checkout。",
    "en-US": () =>
      "work-intelligence is registered, but its command is not Work Intelligence; it may be an old setting, a custom command, or point to a checkout that no longer exists.",
  },
  mcpOtherFix: {
    "zh-TW": (command: string) =>
      `確認這個項目是否還需要。要改用 Work Intelligence：在桌面 App 的 Agent 頁選擇「改由桌面 App 管理…」，或執行 ${command} 預覽後確認。`,
    "en-US": (command: string) =>
      `Check whether this entry is still needed. To use Work Intelligence instead: choose to have the desktop App manage it on the Agents page of the desktop App, or run ${command}, review the preview and confirm.`,
  },
  mcpMissing: {
    "zh-TW": () => "未找到全域 work-intelligence MCP 註冊。",
    "en-US": () => "No global work-intelligence MCP registration was found.",
  },
  unknown: {
    "zh-TW": () => "未知",
    "en-US": () => "unknown",
  },
  nodeNoSqlite: {
    "zh-TW": () => "缺少內建的 node:sqlite",
    "en-US": () => "the built-in node:sqlite is missing",
  },
  nodeNoFts5: {
    "zh-TW": () => "SQLite 缺少搜尋索引需要的 FTS5",
    "en-US": () => "SQLite lacks FTS5, which the search index needs",
  },
  nodeOutOfRange: {
    "zh-TW": (range: string) => `目前版本不在支援範圍 ${range}`,
    "en-US": (range: string) => `the current version is outside the supported range ${range}`,
  },
  nodeDetail: {
    "zh-TW": (
      node: string,
      sqlite: boolean,
      fts5: boolean,
      wal: { version: string; affected: boolean } | undefined,
      range: string,
    ) =>
      `目前版本 ${node}，node:sqlite ${sqlite ? "可用" : "無法使用"}，FTS5 ${fts5 ? "可用" : "無法使用"}` +
      `${wal ? `，SQLite ${wal.version}${wal.affected ? "（可能受 WAL-reset 資料庫損毀問題影響）" : ""}` : ""}` +
      `；需要 Node.js ${range}。`,
    "en-US": (
      node: string,
      sqlite: boolean,
      fts5: boolean,
      wal: { version: string; affected: boolean } | undefined,
      range: string,
    ) =>
      `Current version ${node}, node:sqlite ${sqlite ? "available" : "unavailable"}, FTS5 ${fts5 ? "available" : "unavailable"}` +
      `${wal ? `, SQLite ${wal.version}${wal.affected ? " (may be affected by the WAL-reset database corruption problem)" : ""}` : ""}` +
      `; Node.js ${range} is required.`,
  },
  nodeMissingFix: {
    "zh-TW": (range: string, reason: string) => `請改用符合 ${range} 的 Node.js（原因：${reason}）。`,
    "en-US": (range: string, reason: string) => `Use a Node.js that matches ${range} (reason: ${reason}).`,
  },
  nodeWalFix: {
    "zh-TW": (range: string, fixedIn: string | undefined) =>
      `請改用符合 ${range} 的官方 Node.js，它內建已修正的 SQLite；若 Node.js 使用系統的 SQLite，${fixedIn ? `請讓它達到 ${fixedIn} 以上。` : "請升級到已修正 WAL-reset 的版本。"}`,
    "en-US": (range: string, fixedIn: string | undefined) =>
      `Use an official Node.js that matches ${range}, which bundles a fixed SQLite; if Node.js uses the system SQLite, ${fixedIn ? `bring it to ${fixedIn} or later.` : "upgrade it to a version with the WAL-reset fix."}`,
  },
  envTitle: {
    "zh-TW": () => "環境設定",
    "en-US": () => "Environment settings",
  },
  envDetail: {
    "zh-TW": () => "WORK_INTELLIGENCE_DB、WORK_INTELLIGENCE_PORT 或 WORK_INTELLIGENCE_BACKUP_DIR 格式無效。",
    "en-US": () =>
      "WORK_INTELLIGENCE_DB, WORK_INTELLIGENCE_PORT or WORK_INTELLIGENCE_BACKUP_DIR is not in a valid format.",
  },
  envFix: {
    "zh-TW": () => "請確認資料庫路徑非空，並讓 port 為 1 到 65535 的整數。",
    "en-US": () => "Make sure the database path is not empty and the port is an integer from 1 to 65535.",
  },
  rootDbTitle: {
    "zh-TW": () => "repo 根目錄的資料庫檔",
    "en-US": () => "Database files in the repo root",
  },
  rootDbDetail: {
    "zh-TW": (names: readonly string[]) => `repo 根目錄有 ${names.length} 個 SQLite 檔案：${names.join("、")}。`,
    "en-US": (names: readonly string[]) => `The repo root has ${names.length} SQLite file(s): ${names.join(", ")}.`,
  },
  rootDbFix: {
    "zh-TW": () => "這可能是路徑設定錯誤產生的資料庫；確認內容後自行搬移或刪除（診斷程序不會讀取或刪除它們）。",
    "en-US": () =>
      "These may be databases created by a wrong path setting; check their contents, then move or delete them yourself (the diagnosis does not read or delete them).",
  },
  missingSummary: {
    "zh-TW": (names: readonly string[], total: number) =>
      names.join("、") + (total > names.length ? " 等，共 " + total + " 項" : ""),
    "en-US": (names: readonly string[], total: number) =>
      names.join(", ") + (total > names.length ? ", " + total + " items in total" : ""),
  },
  reinstall: {
    "zh-TW": () => "重新下載對應版本的 Work Intelligence 套件並覆蓋安裝。",
    "en-US": () => "Download the Work Intelligence package of the matching version again and install over this one.",
  },
  packageFilesTitle: {
    "zh-TW": () => "套件檔案",
    "en-US": () => "Package files",
  },
  packageFilesOk: {
    "zh-TW": () => "server、MCP、Web 與 Agent 資源的必要檔案都完整。",
    "en-US": () => "All required files of the server, MCP, Web and Agent resources are present.",
  },
  packageFilesMissing: {
    "zh-TW": (summary: string) => "缺少必要檔案：" + summary + "。",
    "en-US": (summary: string) => "Required files are missing: " + summary + ".",
  },
  packageVersionTitle: {
    "zh-TW": () => "套件版本",
    "en-US": () => "Package version",
  },
  packageVersionOk: {
    "zh-TW": (version: string) => "執行中的程式、套件與 libexec 都是 " + version + "。",
    "en-US": (version: string) => "The running program, the package and libexec are all " + version + ".",
  },
  unreadableVersion: {
    "zh-TW": () => "無法讀取",
    "en-US": () => "unreadable",
  },
  packageVersionMismatch: {
    "zh-TW": (running: string, pkg: string, libexec: string) =>
      `執行中的程式 ${running}，套件 package.json ${pkg}，libexec ${libexec}；版本不一致。`,
    "en-US": (running: string, pkg: string, libexec: string) =>
      `Running program ${running}, package package.json ${pkg}, libexec ${libexec}; the versions differ.`,
  },
  pnpmVersion: {
    "zh-TW": (installed: string, required: string) => "目前版本 " + installed + "；專案要求 " + required + "。",
    "en-US": (installed: string, required: string) =>
      "Current version " + installed + "; the project requires " + required + ".",
  },
  pnpmUnknown: {
    "zh-TW": (required: string) => "無法取得 pnpm 版本；專案要求 " + required + "。",
    "en-US": (required: string) => "The pnpm version could not be read; the project requires " + required + ".",
  },
  pnpmFix: {
    "zh-TW": (check: string) => `使用符合 package.json 要求的 pnpm 版本執行 pnpm install 與 ${check}。`,
    "en-US": (check: string) =>
      `Run pnpm install and ${check} with a pnpm version that meets the requirement in package.json.`,
  },
  buildTitle: {
    "zh-TW": () => "Build 檔案",
    "en-US": () => "Build files",
  },
  buildOk: {
    "zh-TW": () => "server、MCP、Web 與 workspace 的必要 dist 檔案都完整。",
    "en-US": () => "All required dist files of the server, MCP, Web and workspace packages are present.",
  },
  buildMissing: {
    "zh-TW": (summary: string) => "缺少必要 dist 檔案：" + summary + "。",
    "en-US": (summary: string) => "Required dist files are missing: " + summary + ".",
  },
  buildFix: {
    "zh-TW": () => "在專案根目錄執行 pnpm build。",
    "en-US": () => "Run pnpm build in the project root.",
  },
  serviceTitle: {
    "zh-TW": () => "登入自動啟動服務",
    "en-US": () => "Start-at-login service",
  },
  serviceStandalone: {
    "zh-TW": () => "獨立套件目前不管理登入自動啟動服務，診斷也不會查詢系統服務管理器。",
    "en-US": () =>
      "The standalone package does not manage a start-at-login service, and the diagnosis does not query the system service manager.",
  },
  mcpUpdatable: {
    "zh-TW": (count: number) => `${count} 個 MCP 連線有新版可用，仍可照常讀寫。`,
    "en-US": (count: number) =>
      `${count} MCP connection(s) have a newer version available; reading and writing still work as usual.`,
  },
  mcpRestart: {
    "zh-TW": (active: number, outdated: number, message: string) =>
      `${active} 個可監測 MCP 連線中，${outdated} 個需要重新連線。 ${message}`.trim(),
    "en-US": (active: number, outdated: number, message: string) =>
      `Of ${active} monitored MCP connection(s), ${outdated} need to reconnect. ${message}`.trim(),
  },
  mcpCurrent: {
    "zh-TW": (active: number) => `${active} 個可監測 MCP 連線均使用目前建置。`,
    "en-US": (active: number) => `All ${active} monitored MCP connection(s) use the current build.`,
  },
  mcpBuildChanged: {
    "zh-TW": () => "磁碟上的 Work Intelligence MCP 建置已更新，請重新連線 MCP。",
    "en-US": () => "The Work Intelligence MCP build on disk has changed; reconnect MCP.",
  },
  mcpBuildUnverified: {
    "zh-TW": () => "無法確認磁碟上的 MCP 建置；請重新連線 MCP 後再繼續。",
    "en-US": () => "The MCP build on disk cannot be verified; reconnect MCP before continuing.",
  },
  mcpNoConnections: {
    "zh-TW": () => "尚無可監測的 MCP 連線。",
    "en-US": () => "No MCP connection is being monitored yet.",
  },
  mcpReconnect: {
    "zh-TW": () => "請在 Agent 用戶端重新連線 Work Intelligence MCP。",
    "en-US": () => "Reconnect the Work Intelligence MCP in the Agent client.",
  },
  mcpCompatible: {
    "zh-TW": () => "目前契約相容，可照常讀寫；收尾後重新連線即可載入新版。",
    "en-US": () =>
      "The current contract is compatible, so reading and writing work as usual; reconnect after wrapping up to load the new version.",
  },
  mcpNoHeartbeat: {
    "zh-TW": () => "尚無可監測的 MCP heartbeat；重新連線後可確認 Agent 使用的建置。",
    "en-US": () =>
      "There is no MCP heartbeat to monitor yet; after reconnecting, the build the Agent uses can be confirmed.",
  },
  mcpRebuild: {
    "zh-TW": () => "請確認建置完成後重新執行 doctor。",
    "en-US": () => "Make sure the build has finished, then run doctor again.",
  },
  serviceState: {
    "zh-TW": (state: UserServiceStatus["state"]) =>
      ({
        running: "正在執行",
        stopped: "已安裝但目前未執行",
        invalid: "已安裝，但服務管理器無法載入服務設定",
        not_installed: "尚未安裝",
        unavailable: "無法判定服務管理器狀態",
        unsupported: "此作業系統不支援自動啟動服務",
      })[state],
    "en-US": (state: UserServiceStatus["state"]) =>
      ({
        running: "Running",
        stopped: "Installed but not running",
        invalid: "Installed, but the service manager cannot load the service configuration",
        not_installed: "Not installed",
        unavailable: "The service manager status cannot be determined",
        unsupported: "Start at login is not supported on this operating system",
      })[state],
  },
  noManager: {
    "zh-TW": () => "服務管理器未提供",
    "en-US": () => "No service manager",
  },
  cannotRun: {
    "zh-TW": () => "無法執行",
    "en-US": () => "cannot run",
  },
  serviceDetail: {
    "zh-TW": (
      manager: string,
      label: string,
      database: string,
      backups: string,
      log: string,
      node: { executable: string; version: string } | undefined,
    ) =>
      `${manager}；${label}。資料庫：${database}；備份：${backups}；日誌：${log}` +
      `${node ? `；Node.js：${node.executable}（${node.version}）` : ""}。`,
    "en-US": (
      manager: string,
      label: string,
      database: string,
      backups: string,
      log: string,
      node: { executable: string; version: string } | undefined,
    ) =>
      `${manager}; ${label}. Database: ${database}; backups: ${backups}; log: ${log}` +
      `${node ? `; Node.js: ${node.executable} (${node.version})` : ""}.`,
  },
  serviceInstallFix: {
    "zh-TW": (install: string) => `如需在登入時自動啟動，請先執行 pnpm build，再執行 ${install}。`,
    "en-US": (install: string) => `To start automatically at login, run pnpm build first, then ${install}.`,
  },
  serviceInvalidFix: {
    "zh-TW": (install: string, restart: string) =>
      `執行 ${install} 重新寫入服務設定；${restart} 不會改寫設定，修不好這個狀態。`,
    "en-US": (install: string, restart: string) =>
      `Run ${install} to write the service configuration again; ${restart} does not rewrite it and cannot fix this state.`,
  },
  serviceStatusFix: {
    "zh-TW": (status: string, install: string) => `執行 ${status} 查看狀態；若服務已停止，可重新執行 ${install}。`,
    "en-US": (status: string, install: string) =>
      `Run ${status} to check the status; if the service has stopped, run ${install} again.`,
  },
  dbPathTitle: {
    "zh-TW": () => "資料庫路徑",
    "en-US": () => "Database path",
  },
  driveRelative: {
    "zh-TW": (value: string) => `WORK_INTELLIGENCE_DB 的值「${value}」是磁碟相對路徑，反斜線可能被 shell 吃掉了。`,
    "en-US": (value: string) =>
      `The WORK_INTELLIGENCE_DB value "${value}" is a drive-relative path; the shell may have eaten the backslashes.`,
  },
  driveRelativeFix: {
    "zh-TW": () => "請改用正斜線，或以引號包住完整絕對路徑（PowerShell 中用單引號）。",
    "en-US": () => "Use forward slashes, or quote the full absolute path (single quotes in PowerShell).",
  },
  configBase: {
    "zh-TW": (directory: string) => `設定目錄 ${directory}`,
    "en-US": (directory: string) => `the configuration directory ${directory}`,
  },
  repoRootBase: {
    "zh-TW": () => "repo 根目錄",
    "en-US": () => "the repo root",
  },
  relativePath: {
    "zh-TW": (base: string, path: string) => `WORK_INTELLIGENCE_DB 是相對路徑，已以${base}解析為 ${path}。`,
    "en-US": (base: string, path: string) =>
      `WORK_INTELLIGENCE_DB is a relative path; resolved against ${base} to ${path}.`,
  },
  noBackup: {
    "zh-TW": () => "尚無自動備份",
    "en-US": () => "no automatic backup yet",
  },
  databaseTitle: {
    "zh-TW": () => "資料庫",
    "en-US": () => "Database",
  },
  dbMissing: {
    "zh-TW": (path: string, backup: string) => path + " 尚未建立；最近自動備份：" + backup + "。",
    "en-US": (path: string, backup: string) =>
      path + " has not been created yet; latest automatic backup: " + backup + ".",
  },
  dbMissingFix: {
    "zh-TW": (start: string) => `第一次啟動 ${start} 後會建立資料庫。`,
    "en-US": (start: string) => `The database is created the first time ${start} is started.`,
  },
  dbUnreadable: {
    "zh-TW": (path: string) => path + " 無法以唯讀模式檢查；大小與 schema 版本無法取得。",
    "en-US": (path: string) =>
      path + " cannot be checked in read-only mode; its size and schema version are not available.",
  },
  dbUnreadableFix: {
    "zh-TW": (backup: string) => `確認檔案權限與 SQLite 狀態，再用備份還原或執行 ${backup}。`,
    "en-US": (backup: string) =>
      `Check the file permissions and the state of SQLite, then restore from a backup or run ${backup}.`,
  },
  dbUnhealthy: {
    "zh-TW": (path: string, size: string, schema: number, backup: string) =>
      path + "，大小 " + size + "，integrity_check 失敗，schema v" + schema + "；最近自動備份：" + backup + "。",
    "en-US": (path: string, size: string, schema: number, backup: string) =>
      path +
      ", size " +
      size +
      ", integrity_check failed, schema v" +
      schema +
      "; latest automatic backup: " +
      backup +
      ".",
  },
  dbUnhealthyFix: {
    "zh-TW": () => "停止寫入並檢查備份；診斷程序沒有修改資料庫。",
    "en-US": () => "Stop writing and check the backups; the diagnosis did not modify the database.",
  },
  dbOk: {
    "zh-TW": (path: string, size: string, schema: number, backup: string) =>
      path + "，大小 " + size + "，integrity_check 正常，schema v" + schema + "；最近自動備份：" + backup + "。",
    "en-US": (path: string, size: string, schema: number, backup: string) =>
      path +
      ", size " +
      size +
      ", integrity_check passed, schema v" +
      schema +
      "; latest automatic backup: " +
      backup +
      ".",
  },
  foreignKeyViolations: {
    "zh-TW": (count: number) => `另外有 ${count} 筆資料指向不存在的項目；它們保持原樣。`,
    "en-US": (count: number) =>
      ` ${count} stored row(s) point to an item that does not exist; they are left as they are.`,
  },
  permissionsTitle: {
    "zh-TW": () => "資料庫檔案權限",
    "en-US": () => "Database file permissions",
  },
  permissions: {
    "zh-TW": (entries: readonly { path: string; mode: string }[]) =>
      `${entries.map((entry) => `${entry.path}（${entry.mode}）`).join("、")} 允許同一台電腦上的其他使用者存取；資料庫內有工作紀錄。`,
    "en-US": (entries: readonly { path: string; mode: string }[]) =>
      `${entries.map((entry) => `${entry.path} (${entry.mode})`).join(", ")} can be accessed by other users of this computer; the database holds work records.`,
  },
  permissionsFix: {
    "zh-TW": () =>
      "執行 chmod 700 與 chmod 600 收緊：資料庫目錄設為 700，資料庫與 -wal、-shm 檔設為 600；診斷程序不會自動修改。若目錄是共用資料夾，請改把資料庫放到專用目錄。",
    "en-US": () =>
      "Tighten them with chmod 700 and chmod 600: set the database directory to 700, and the database, -wal and -shm files to 600; the diagnosis changes nothing by itself. If the directory is a shared folder, move the database to a dedicated directory instead.",
  },
  reclaimTitle: {
    "zh-TW": () => "可回收空間",
    "en-US": () => "Reclaimable space",
  },
  reclaim: {
    "zh-TW": (size: string, share: number) =>
      `資料庫檔案內有 ${size} 未使用空間（約占 ${share}%）；SQLite 會留給之後的資料重複使用，不影響運作。`,
    "en-US": (size: string, share: number) =>
      `The database file has ${size} of unused space (about ${share}%); SQLite keeps it to reuse for later data, and it does not affect operation.`,
  },
  reclaimFix: {
    "zh-TW": (maintain: string) =>
      `如要縮小檔案，先停止 server 與 Agent，再執行 ${maintain}（會先備份）；診斷程序不會自動執行。`,
    "en-US": (maintain: string) =>
      `To shrink the file, stop the server and Agents first, then run ${maintain} (it backs up first); the diagnosis does not run it by itself.`,
  },
  maintenanceTitle: {
    "zh-TW": () => "資料庫維護",
    "en-US": () => "Database maintenance",
  },
  neverMaintained: {
    "zh-TW": () => "尚無維護紀錄。",
    "en-US": () => "No maintenance has been recorded yet.",
  },
  neverMaintainedFix: {
    "zh-TW": (maintain: string) => `執行 ${maintain} 建立備份、整理資料庫並重建搜尋索引。`,
    "en-US": (maintain: string) => `Run ${maintain} to make a backup, tidy the database and rebuild the search index.`,
  },
  maintained: {
    "zh-TW": (at: string, backup: string, sessions: number, knowledge: number, chunks: number, paths: number) =>
      `完成於 ${at}；備份 ${backup}；重新索引 ${sessions} 筆 Session、${knowledge} 筆 Knowledge，共 ${chunks} 個搜尋段落與 ${paths} 個路徑。`,
    "en-US": (at: string, backup: string, sessions: number, knowledge: number, chunks: number, paths: number) =>
      `Completed at ${at}; backup ${backup}; reindexed ${sessions} Session(s) and ${knowledge} Knowledge item(s), ${chunks} search passage(s) and ${paths} path(s) in total.`,
  },
  maintenanceUnfinished: {
    "zh-TW": (at: string, backup: string) => `最近一次維護於 ${at} 開始但未完成；備份 ${backup}。`,
    "en-US": (at: string, backup: string) =>
      `The last maintenance started at ${at} but did not finish; backup ${backup}.`,
  },
  maintenanceFailed: {
    "zh-TW": (at: string, backup: string, code: string) =>
      `最近一次維護於 ${at} 未完成；備份 ${backup}；分類 ${code}。`,
    "en-US": (at: string, backup: string, code: string) =>
      `The last maintenance did not complete at ${at}; backup ${backup}; category ${code}.`,
  },
  maintenanceFix: {
    "zh-TW": (maintain: string) =>
      `確認 server 與 Agent 已停止，再次執行 ${maintain}；如仍失敗，請依疑難排解從維護前備份還原。`,
    "en-US": (maintain: string) =>
      `Make sure the server and Agents are stopped and run ${maintain} again; if it still fails, restore from the backup made before maintenance as described in troubleshooting.`,
  },
  apiHealthy: {
    "zh-TW": (port: number) => "127.0.0.1:" + port + " 的 /api/health 正常。",
    "en-US": (port: number) => "/api/health on 127.0.0.1:" + port + " is healthy.",
  },
  apiOccupied: {
    "zh-TW": (port: number) => "port " + port + " 已被占用，但回應不是可識別的 Work Intelligence API。",
    "en-US": (port: number) =>
      "port " + port + " is in use, but the response is not a recognizable Work Intelligence API.",
  },
  apiOccupiedFix: {
    "zh-TW": () => "停止占用該 port 的程式，或設定 WORK_INTELLIGENCE_PORT 後重新啟動。",
    "en-US": () => "Stop the program using that port, or set WORK_INTELLIGENCE_PORT and restart.",
  },
  apiOffline: {
    "zh-TW": (port: number) => "port " + port + " 可用，但 /api/health 無法連線。",
    "en-US": (port: number) => "port " + port + " is free, but /api/health cannot be reached.",
  },
  apiOfflineFix: {
    "zh-TW": (standalone: boolean, start: string) => `${standalone ? "" : "在專案根目錄"}執行 ${start}。`,
    "en-US": (standalone: boolean, start: string) => `Run ${start}${standalone ? "" : " in the project root"}.`,
  },
  movedTitle: {
    "zh-TW": (agent: string) => `${agent} 設定位置`,
    "en-US": (agent: string) => `${agent} settings location`,
  },
  movedFix: {
    "zh-TW": (command: string) => `確定要移除上次寫入的設定時，執行 ${command}。`,
    "en-US": (command: string) => `Once you are sure you want to remove what the last setup wrote, run ${command}.`,
  },
  claudePluginDuplicated: {
    "zh-TW": () =>
      "work-intelligence plugin 已啟用，但全域設定也註冊了 work-intelligence MCP 或 Stop hook；Agent 會看到兩份相同工具與提醒。",
    "en-US": () =>
      "The work-intelligence plugin is enabled, but the global configuration also registers the work-intelligence MCP or Stop hook; the Agent sees two copies of the same tools and reminders.",
  },
  claudePluginOk: {
    "zh-TW": () => "work-intelligence plugin 已啟用，提供 MCP、skill 與 Stop hook。",
    "en-US": () => "The work-intelligence plugin is enabled and provides the MCP, skill and Stop hook.",
  },
  claudePluginFix: {
    "zh-TW": (setup: string, hookTarget: string) =>
      `保留一種接法即可：停用 plugin，或移除手動註冊。由 ${setup} 安裝的用 ${setup} --uninstall 移除（也會移除 Codex 的設定）；手動加入的請執行 claude mcp remove work-intelligence --scope user，並刪除 Claude settings.json 中${hookTarget}的 Stop hook。plugin 不會自動移除任何設定。`,
    "en-US": (setup: string, hookTarget: string) =>
      `Keep only one way of connecting: disable the plugin, or remove the manual registration. Remove what ${setup} installed with ${setup} --uninstall (this also removes the Codex configuration); for manual entries run claude mcp remove work-intelligence --scope user, and delete the Stop hook in the Claude settings.json ${hookTarget}. The plugin removes no configuration by itself.`,
  },
  claudeMcpFix: {
    "zh-TW": () => "依 docs/agent-setup.md 以 user scope 註冊 work-intelligence。",
    "en-US": () => "Register work-intelligence with user scope as described in docs/agent-setup.md.",
  },
  claudeMcpUnknown: {
    "zh-TW": () => "無法判定 Claude MCP 註冊狀態；.claude.json 無法讀取或不是有效 JSON。",
    "en-US": () =>
      "The Claude MCP registration cannot be determined; .claude.json cannot be read or is not valid JSON.",
  },
  claudeMcpUnknownFix: {
    "zh-TW": (check: string) => `確認 .claude.json 存在且可讀、格式有效後重新執行 ${check}。`,
    "en-US": (check: string) => `Make sure .claude.json exists, is readable and is valid, then run ${check} again.`,
  },
  codexDuplicateMcp: {
    "zh-TW": () => "config.toml 也註冊了 work-intelligence MCP",
    "en-US": () => "config.toml also registers the work-intelligence MCP",
  },
  codexDuplicateHook: {
    "zh-TW": () => "hooks.json 也設定了保存提醒 hook",
    "en-US": () => "hooks.json also configures the save-reminder hooks",
  },
  codexPluginDuplicated: {
    "zh-TW": (duplicates: readonly string[]) =>
      `work-intelligence plugin 已啟用，但${duplicates.join("，")}；Agent 會看到兩份相同的工具或提醒。`,
    "en-US": (duplicates: readonly string[]) =>
      `The work-intelligence plugin is enabled, but ${duplicates.join(", and ")}; the Agent sees two copies of the same tools or reminders.`,
  },
  codexPluginOk: {
    "zh-TW": () =>
      "work-intelligence plugin 已啟用，提供 MCP、skill 與保存提醒 hook；hook 需在 Codex 的 /hooks 審查並信任才會執行。",
    "en-US": () =>
      "The work-intelligence plugin is enabled and provides the MCP, skill and save-reminder hooks; the hooks run only after being reviewed and trusted in /hooks in Codex.",
  },
  codexKeepOne: {
    "zh-TW": () => "保留一種接法即可：停用 plugin，或移除手動設定。",
    "en-US": () => "Keep only one way of connecting: disable the plugin, or remove the manual configuration.",
  },
  codexRemoveMcp: {
    "zh-TW": () => "執行 codex mcp remove work-intelligence。",
    "en-US": () => "Run codex mcp remove work-intelligence.",
  },
  codexRemoveHook: {
    "zh-TW": (hookTarget: string) => `刪除 Codex hooks.json 中${hookTarget}的項目。`,
    "en-US": (hookTarget: string) => `Delete the entries in the Codex hooks.json ${hookTarget}.`,
  },
  pluginKeeps: {
    "zh-TW": () => "plugin 不會自動移除任何設定。",
    "en-US": () => "The plugin removes no configuration by itself.",
  },
  codexTrustPlugin: {
    "zh-TW": () => "在 Codex 執行 /hooks，檢視並信任 work-intelligence plugin 的 hooks。",
    "en-US": () => "Run /hooks in Codex, then review and trust the hooks of the work-intelligence plugin.",
  },
  sentences: {
    "zh-TW": (parts: readonly string[]) => parts.join(""),
    "en-US": (parts: readonly string[]) => parts.join(" "),
  },
  codexMcpFix: {
    "zh-TW": () => "依 docs/agent-setup.md 註冊 work-intelligence MCP。",
    "en-US": () => "Register the work-intelligence MCP as described in docs/agent-setup.md.",
  },
  codexMcpUnknown: {
    "zh-TW": () => "無法判定 Codex MCP 註冊狀態；config.toml 無法讀取或格式無法判定。",
    "en-US": () =>
      "The Codex MCP registration cannot be determined; config.toml cannot be read or its format cannot be determined.",
  },
  codexMcpUnknownFix: {
    "zh-TW": (check: string) => `確認 CODEX_HOME 下的 config.toml 存在且可讀、格式有效後重新執行 ${check}。`,
    "en-US": (check: string) =>
      `Make sure config.toml under CODEX_HOME exists, is readable and is valid, then run ${check} again.`,
  },
  skillFix: {
    "zh-TW": (setup: string) => `執行 ${setup} 預覽並依提示安裝或更新 skill。`,
    "en-US": (setup: string) => `Run ${setup} to preview, then install or update the skill as prompted.`,
  },
  staleFix: {
    "zh-TW": (setup: string) => `重新執行 ${setup} 預覽後確認，或在桌面 App 的 Agent 頁選擇「改由桌面 App 管理…」。`,
    "en-US": (setup: string) =>
      `Run ${setup} again, review the preview and confirm, or choose to have the desktop App manage it on the Agents page of the desktop App.`,
  },
  claudeHookTitle: {
    "zh-TW": () => "Claude 全域 hook",
    "en-US": () => "Claude global hook",
  },
  claudeHookUnknown: {
    "zh-TW": () => "無法判定 Claude Stop hook 狀態；settings.json 無法讀取或不是有效 JSON。",
    "en-US": () =>
      "The Claude Stop hook status cannot be determined; settings.json cannot be read or is not valid JSON.",
  },
  claudeHookDisabled: {
    "zh-TW": () => "settings.json 設定了 disableAllHooks；Claude Code 不會執行任何 hook。",
    "en-US": () => "settings.json sets disableAllHooks; Claude Code runs no hooks.",
  },
  claudeHookInstalled: {
    "zh-TW": (target: string, startGuard: boolean) =>
      `全域 Stop、PreCompact 與 SessionStart（compact）hook 已設定指向${target}${startGuard ? "" : "，未設定 PreToolUse hook（保存前提示開始時間）"}；doctor 只檢查設定檔，沒有執行 hook。`,
    "en-US": (target: string, startGuard: boolean) =>
      `The global Stop, PreCompact and SessionStart (compact) hooks are configured to point to ${target}${startGuard ? "" : "; the PreToolUse hook (start time hint before saving) is not configured"}; doctor only checks the configuration files and did not run the hooks.`,
  },
  claudeHookNoCompaction: {
    "zh-TW": () =>
      "全域 Stop hook 已設定，但未設定 PreCompact 與 SessionStart（compact）hook，上下文壓縮後可能遺失未保存工作的開始時間與改過的檔案；doctor 沒有執行 hook。",
    "en-US": () =>
      "The global Stop hook is configured, but the PreCompact and SessionStart (compact) hooks are not, so after context compaction the start time and changed files of unsaved work may be lost; doctor did not run the hooks.",
  },
  claudeHookAbsent: {
    "zh-TW": () => "dist 腳本存在，但目前 Claude 設定目錄的 settings.json 沒有指向它的 Stop hook。",
    "en-US": () =>
      "The dist script exists, but settings.json in the current Claude configuration directory has no Stop hook pointing to it.",
  },
  scriptMissing: {
    "zh-TW": (path: string) => `${path} 不存在。`,
    "en-US": (path: string) => `${path} does not exist.`,
  },
  claudeHookConfirm: {
    "zh-TW": () => "在 Claude Code 工作階段確認 Stop hook 執行與提醒結果。",
    "en-US": () => "In a Claude Code session, check that the Stop hook runs and what it reminds you of.",
  },
  claudeHookAddGuard: {
    "zh-TW": (setup: string) =>
      `執行 ${setup}，預覽後確認即可補上 PreToolUse hook（保存前提示開始時間），或更新 plugin。`,
    "en-US": (setup: string) =>
      `Run ${setup}, review the preview and confirm to add the PreToolUse hook (start time hint before saving), or update the plugin.`,
  },
  claudeHookAddCompaction: {
    "zh-TW": (setup: string) => `執行 ${setup}，預覽後確認即可補上壓縮前後的提醒 hook。`,
    "en-US": (setup: string) =>
      `Run ${setup}, review the preview and confirm to add the reminder hooks around compaction.`,
  },
  claudeHookUnknownFix: {
    "zh-TW": (check: string) => `確認 Claude 設定目錄中的 settings.json 存在且可讀、格式有效後重新執行 ${check}。`,
    "en-US": (check: string) =>
      `Make sure settings.json in the Claude configuration directory exists, is readable and is valid, then run ${check} again.`,
  },
  claudeHookDisabledFix: {
    "zh-TW": (check: string) => `如要使用保存提醒，請手動移除 settings.json 的 disableAllHooks，再重跑 ${check}。`,
    "en-US": (check: string) =>
      `To use the save reminder, remove disableAllHooks from settings.json by hand, then run ${check} again.`,
  },
  claudeHookSetup: {
    "zh-TW": (setup: string) => `執行 ${setup} 設定全域 Claude hook。`,
    "en-US": (setup: string) => `Run ${setup} to configure the global Claude hook.`,
  },
  claudeHookBuild: {
    "zh-TW": () => "先執行 pnpm build，再依 docs/agent-setup.md 設定全域 Claude hook。",
    "en-US": () => "Run pnpm build first, then configure the global Claude hook as described in docs/agent-setup.md.",
  },
  codexHookTitle: {
    "zh-TW": () => "Codex 全域 hook",
    "en-US": () => "Codex global hook",
  },
  codexHookUnknown: {
    "zh-TW": () => "無法判定 Codex hook 狀態；config.toml 或 hooks.json 無法讀取或格式無法判定。",
    "en-US": () =>
      "The Codex hook status cannot be determined; config.toml or hooks.json cannot be read or its format cannot be determined.",
  },
  codexHookDisabled: {
    "zh-TW": () => "config.toml 明確停用了 Codex hooks；hooks.json 即使有設定也不代表會執行。",
    "en-US": () => "config.toml explicitly disables Codex hooks; even if hooks.json has settings, they do not run.",
  },
  codexHookInstalled: {
    "zh-TW": (segmentStart: boolean, compaction: boolean, startGuard: boolean) =>
      `${
        segmentStart
          ? "PostToolUse、Stop 與 UserPromptSubmit hook 已設定"
          : "PostToolUse 與 Stop hook 已設定，未設定 UserPromptSubmit"
      }${compaction ? "" : "，未設定壓縮後提醒的 SessionStart（compact）hook"}${startGuard ? "" : "，未設定 PreToolUse hook（保存前提示開始時間）"}；Codex 仍需在 /hooks 審查並信任，doctor 沒有執行 hook。`,
    "en-US": (segmentStart: boolean, compaction: boolean, startGuard: boolean) =>
      `${
        segmentStart
          ? "The PostToolUse, Stop and UserPromptSubmit hooks are configured"
          : "The PostToolUse and Stop hooks are configured; UserPromptSubmit is not"
      }${compaction ? "" : "; the SessionStart (compact) hook for the reminder after compaction is not configured"}${startGuard ? "" : "; the PreToolUse hook (start time hint before saving) is not configured"}; Codex still needs them reviewed and trusted in /hooks, and doctor did not run the hooks.`,
  },
  codexLegacyMatcher: {
    "zh-TW": () =>
      "PostToolUse hook 仍使用 MCP dispatcher 之前的舊 matcher，漏掉 work_write_idempotent 的 finalize 呼叫。",
    "en-US": () =>
      "The PostToolUse hook still uses the old matcher from before the MCP dispatcher and misses finalize calls made through work_write_idempotent.",
  },
  codexHookAbsent: {
    "zh-TW": () => "dist 腳本存在，但目前 Codex hooks 設定目錄未同時設定指定的 PostToolUse 與 Stop hook。",
    "en-US": () =>
      "The dist script exists, but the current Codex hooks configuration directory does not have both the PostToolUse and Stop hooks.",
  },
  codexHookUnknownFix: {
    "zh-TW": (check: string) =>
      `確認 CODEX_HOME 下的 config.toml 與 hooks.json 存在且可讀、格式有效後重新執行 ${check}。`,
    "en-US": (check: string) =>
      `Make sure config.toml and hooks.json under CODEX_HOME exist, are readable and are valid, then run ${check} again.`,
  },
  codexHookDisabledFix: {
    "zh-TW": (check: string) =>
      `如要使用此 hook，請先手動檢視並調整 Codex config.toml 的 [features].hooks 設定，再重跑 ${check}。`,
    "en-US": (check: string) =>
      `To use this hook, review and adjust the [features].hooks setting in the Codex config.toml by hand, then run ${check} again.`,
  },
  codexHookTrust: {
    "zh-TW": () => "在 Codex 執行 /hooks，檢視並信任 Work Intelligence hooks；再於工作階段確認執行結果。",
    "en-US": () =>
      "Run /hooks in Codex, then review and trust the Work Intelligence hooks; then check the results in a session.",
  },
  codexHookAddOptional: {
    "zh-TW": (setup: string) =>
      `執行 ${setup} 補上缺少的選用 hook；之後在 Codex 執行 /hooks，檢視並信任 Work Intelligence hooks。`,
    "en-US": (setup: string) =>
      `Run ${setup} to add the missing optional hooks; then run /hooks in Codex and review and trust the Work Intelligence hooks.`,
  },
  codexHookUpdateMatcher: {
    "zh-TW": (setup: string) => `執行 ${setup}，預覽後確認即可更新 matcher；更新後在 Codex /hooks 重新信任。`,
    "en-US": (setup: string) =>
      `Run ${setup}, review the preview and confirm to update the matcher; after updating, trust it again in Codex /hooks.`,
  },
  codexHookSetup: {
    "zh-TW": (setup: string) => `執行 ${setup} 設定全域 Codex hook。`,
    "en-US": (setup: string) => `Run ${setup} to configure the global Codex hook.`,
  },
  codexHookBuild: {
    "zh-TW": () => "先執行 pnpm build，再依 docs/agent-setup.md 設定全域 Codex hook。",
    "en-US": () => "Run pnpm build first, then configure the global Codex hook as described in docs/agent-setup.md.",
  },
  projectionsTitle: {
    "zh-TW": () => "投影",
    "en-US": () => "Projections",
  },
  projectionsUnreadable: {
    "zh-TW": () => "無法讀取投影狀態。",
    "en-US": () => "The state of the projections could not be read.",
  },
  projectionTitle: {
    "zh-TW": (name: string) => `投影 ${name}`,
    "en-US": (name: string) => `Projection ${name}`,
  },
  projectionRest: {
    "zh-TW": (walks: number, skipped: number, holds: boolean) =>
      `未完成的群組走訪 ${walks} 個；略過 ${skipped} 筆。${holds ? "回收界線由它決定。" : ""}`,
    "en-US": (walks: number, skipped: number, holds: boolean) =>
      `Unfinished group walks: ${walks}; skipped records: ${skipped}.${holds ? " It sets the reclaim bound." : ""}`,
  },
  projectionUnknown: {
    "zh-TW": (version: number | undefined) =>
      `本版沒有這個投影（存的版本 ${version ?? "無"}）；它的狀態列擋住佇列回收。`,
    "en-US": (version: number | undefined) =>
      `This version has no such projection (stored version ${version ?? "none"}); its state row holds back the queue's reclaim. `,
  },
  projectionUnknownFix: {
    "zh-TW": () => "使用建立它的版本，或等移除它的資料庫升級。",
    "en-US": () => "Use the version that built it, or wait for the database upgrade that removes it.",
  },
  projectionNotBuilt: {
    "zh-TW": () => "尚未建立，之後的第一片會全量建立。",
    "en-US": () => "Not built yet; the next slice starts building all of it. ",
  },
  projectionNewer: {
    "zh-TW": (stored: number, own: number) => `由較新版本建立（版本 ${stored}，本版 ${own}）；本版不執行它。`,
    "en-US": (stored: number, own: number) =>
      `Built by a newer version (version ${stored}, this one ${own}); this version does not run it. `,
  },
  projectionNewerFix: {
    "zh-TW": () => "改用較新的版本。",
    "en-US": () => "Use the newer version.",
  },
  projectionOutdated: {
    "zh-TW": (stored: number, own: number) => `待重建（版本 ${stored}，本版 ${own}）；`,
    "en-US": (stored: number, own: number) => `To be rebuilt (version ${stored}, this one ${own}); `,
  },
  projectionCurrent: {
    "zh-TW": () => "目前；",
    "en-US": () => "Current; ",
  },
  projectionPending: {
    "zh-TW": (revision: number | undefined) =>
      revision === undefined ? "待處理；" : `待處理（最低待處理修訂號 ${revision}）；`,
    "en-US": (revision: number | undefined) =>
      revision === undefined ? "Pending; " : `Pending (lowest pending revision ${revision}); `,
  },
  projectionBuilding: {
    "zh-TW": () => "全量建立中（剩餘量未知）；",
    "en-US": () => "building all of it (remainder unknown); ",
  },
  projectionGap: {
    "zh-TW": (gap: number) => `落後修訂號距離 ${gap}（不是筆數或時間；等了多久未知）。`,
    "en-US": (gap: number) =>
      `${gap} revisions behind (neither a number of records nor a time; how long it has waited is unknown). `,
  },
  projectionSkippedFix: {
    "zh-TW": (command: string) => `修正資料後會自動重算；也可以執行 ${command}。`,
    "en-US": (command: string) => `It is derived again once the data is corrected; you can also run ${command}.`,
  },
  reportTitle: {
    "zh-TW": () => "Work Intelligence 唯讀診斷",
    "en-US": () => "Work Intelligence read-only diagnosis",
  },
  finding: {
    "zh-TW": (mark: string, title: string, detail: string) => mark + " " + title + "： " + detail,
    "en-US": (mark: string, title: string, detail: string) => mark + " " + title + ": " + detail,
  },
  recommendation: {
    "zh-TW": (text: string) => "  建議：" + text,
    "en-US": (text: string) => "  Recommendation: " + text,
  },
  result: {
    "zh-TW": (errors: number, warnings: number) => "結果：" + errors + " 個錯誤，" + warnings + " 個提醒。",
    "en-US": (errors: number, warnings: number) => "Result: " + errors + " error(s), " + warnings + " warning(s).",
  },
  incomplete: {
    "zh-TW": () => "Work Intelligence 唯讀診斷無法完成；請確認 Node.js 環境後重試。",
    "en-US": () =>
      "The Work Intelligence read-only diagnosis could not finish; check the Node.js environment and try again.",
  },
} satisfies TextTable;
