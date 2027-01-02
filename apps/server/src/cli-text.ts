import type { DatabaseBackupKind, ProjectDataImportConflictCategory } from "@work-intelligence/core";
import type { DisplayLanguage } from "../../../scripts/entry/display-language.mjs";
import type { TextTable } from "./text-table.js";

const BACKUP_KINDS: Record<DisplayLanguage, Record<DatabaseBackupKind, string>> = {
  "zh-TW": {
    automatic: "每日自動",
    manual: "手動",
    migration: "資料庫遷移前",
    deletion: "專案刪除前",
    session_deletion: "Session 刪除前",
    maintenance: "資料維護前",
    restore: "還原前",
    import: "專案資料匯入前",
  },
  "en-US": {
    automatic: "Daily automatic",
    manual: "Manual",
    migration: "Before database migration",
    deletion: "Before project deletion",
    session_deletion: "Before Session deletion",
    maintenance: "Before data maintenance",
    restore: "Before a restore",
    import: "Before project data import",
  },
};

const CONFLICT_CATEGORIES: Record<DisplayLanguage, Record<ProjectDataImportConflictCategory, string>> = {
  "zh-TW": {
    path: "路徑",
    newer_content: "匯入資料較新",
    content: "內容不同",
    blocked: "含有會遮蔽的文字",
    unique: "唯一識別值",
    dependency: "依賴連帶",
    missing_parent: "匯入檔缺少上層資料",
  },
  "en-US": {
    path: "Path",
    newer_content: "Imported data is newer",
    content: "Different content",
    blocked: "Contains text that is masked here",
    unique: "Unique identifier",
    dependency: "Dependent data",
    missing_parent: "Parent data missing from the import file",
  },
};

export const COMMAND_SUMMARIES: Record<DisplayLanguage, readonly (readonly [string, string])[]> = {
  "zh-TW": [
    ["db:maintain", "備份後檢查、整理資料庫並重建搜尋索引"],
    ["db:projections rebuild [名稱]", "清空衍生資料（投影）並從事實重建；省略名稱時重建全部"],
    [
      'db:repair-instants ["--read=<原文>" "--as=<時間>" ...]',
      "列出升級無法保存的時間；對每段原文指定時間後，完成升級（升級前會先備份）",
    ],
    ["db:redact [--dry-run]", "唯讀預覽既有資料的敏感資訊遮蔽數量"],
    ["db:redact --apply", "先備份，再遮蔽資料並標記搜尋索引待更新"],
    [
      "db:redact --private-blocks <範圍> [--apply]",
      "預覽（或加 --apply 套用）所有保存文字的資料中仍以文字保存的 <private> 區塊；範圍取交集：--all、--project <id>、--session <id>、--before <時間>（屬於 Session 的資料比 Session 完成時間，其他比該筆資料最後寫入時間）、--field <表.欄>",
    ],
    ["db:backup", "立即備份（存到資料庫旁的 backups/）"],
    ["db:backups", "列出備份與總大小"],
    ["db:backups --delete <檔名>", "確認後刪除一份備份"],
    ["db:export <檔案>", "把整份資料匯出成一個 .sqlite 檔，帶到別台電腦"],
    ["db:export --all [選項]", "匯出全部專案為可攜式 JSON（只加 --out 時等同 --all）"],
    ["db:export --project <名稱或 id> [選項]", "匯出選的專案為可攜式 JSON（--project 可重複）"],
    ["db:import <檔案> [選項]", "預覽後合併匯入可攜式 JSON"],
    ["db:restore <檔案> [選項]", "用匯出或備份的檔案取代目前的資料"],
    ["track <資料夾> [--name <名稱>] [--yes]", "預覽後把專案加入並設為記錄中"],
    ["usage [--project <名稱>] [--all] [--json] [--for-agent]", "統計本機 Agent 用量（只有次數與 token）"],
  ],
  "en-US": [
    ["db:maintain", "back up, then check and tidy the database and rebuild the search index"],
    [
      "db:projections rebuild [name]",
      "empty the derived data (projections) and rebuild it from the facts; without a name, all of it",
    ],
    [
      'db:repair-instants ["--read=<stored text>" "--as=<time>" ...]',
      "list the times the upgrade cannot store; once each stored text is given a time, finish the upgrade (a backup is made first)",
    ],
    ["db:redact [--dry-run]", "read-only preview of how much sensitive information in existing data would be masked"],
    ["db:redact --apply", "back up first, then mask the data and mark the search index for update"],
    [
      "db:redact --private-blocks <scope> [--apply]",
      "preview (or apply with --apply) the <private> blocks still stored as text in all saved data; scopes intersect: --all, --project <id>, --session <id>, --before <time> (data of a Session is compared by the Session's completion time, other data by when it was last written), --field <table.column>",
    ],
    ["db:backup", "back up now (saved to backups/ next to the database)"],
    ["db:backups", "list backups and their total size"],
    ["db:backups --delete <file name>", "delete one backup after confirmation"],
    ["db:export <file>", "export all data to one .sqlite file to take to another computer"],
    ["db:export --all [options]", "export all projects as portable JSON (--out alone means --all)"],
    [
      "db:export --project <name or id> [options]",
      "export the chosen projects as portable JSON (--project can be repeated)",
    ],
    ["db:import <file> [options]", "preview, then merge-import portable JSON"],
    ["db:restore <file> [options]", "replace the current data with an export or backup file"],
    ["track <folder> [--name <name>] [--yes]", "preview, then add a project and set it to Recording"],
    ["usage [--project <name>] [--all] [--json] [--for-agent]", "count local Agent usage (only counts and tokens)"],
  ],
};

export const CLI_TEXT = {
  exportOptions: {
    "zh-TW": () => `export 選項：
  --out <檔案.json>                  指定可攜式 JSON 匯出檔路徑；沒有 --all／--project 時等同 --all
                                    （整份 SQLite 快照請用 db:export <檔案>）`,
    "en-US": () => `export options:
  --out <file.json>                  path of the portable JSON export file; without --all / --project it means --all
                                    (for a whole SQLite snapshot use db:export <file>)`,
  },
  importOptions: {
    "zh-TW": () => `import 選項：
  --project <名稱或 id>              只匯入檔案中的單一專案；預設為全部
  --remap-root <舊路徑>=<新路徑>     換電腦時替換路徑前綴（可重複）；相同專案 ID 會自動沿用本機路徑
  --strategy <merge|newer-wins>     merge 只新增（預設）；newer-wins 同 ID 內容不同時，用看過另一邊的內容之後才改的那一份
  --take-back <名稱或 id>            放回在這台永久刪除的專案（可重複）；單獨刪除的紀錄不會一起回來
  --differences <newer|local|file>  兩邊內容不同、無法判斷先後的紀錄全部用哪一邊：newer 用修改時間較新的，時間未知的不處理；
                                    沒有指定時不處理：保留本機內容，下次匯入再列出。要逐筆選請用 App
  --dry-run                         只顯示預覽，不寫入資料`,
    "en-US": () => `import options:
  --project <name or id>             import only this project from the file; all by default
  --remap-root <old path>=<new path> replace a path prefix when changing computers (repeatable); the same project ID keeps the local path automatically
  --strategy <merge|newer-wins>     merge only adds (default); newer-wins takes, where the same ID differs, the copy that was changed after taking in the other one
  --take-back <name or id>          put back a project permanently deleted here (repeatable); records deleted by themselves stay out
  --differences <newer|local|file>   which side every record takes that differs on both sides with nothing to say which came later: newer takes the one changed later and leaves records without a time;
                                    without it they are left: the local content stays and the next import lists them again. To choose one by one, use the App
  --dry-run                         only show the preview; write nothing`,
  },
  restoreOptions: {
    "zh-TW": () => `restore 選項：
  --remap-root <舊路徑>=<新路徑>     專案在新電腦的位置不同時，把路徑前綴換掉（可重複）`,
    "en-US": () => `restore options:
  --remap-root <old path>=<new path> replace a path prefix when a project is in a different place on the new computer (repeatable)`,
  },
  repairOptions: {
    "zh-TW": () => `repair-instants 選項：
  "--read=<原文>" "--as=<時間>"       為一段列出的原文指定時間（可重複，每個 --read 後緊接它的 --as）
  "--read-hex=<UTF-8 十六進位>"       同 --read；原文含引號、$、%、\\ 等各種 shell 會改寫的字元時，列出的命令用這個寫法`,
    "en-US": () => `repair-instants options:
  "--read=<stored text>" "--as=<time>"  give a time for one listed stored text (repeatable; each --read is followed directly by its --as)
  "--read-hex=<UTF-8 hex>"              same as --read; the listed commands use this form when the text has quotes, $, %, \\ or other characters a shell rewrites`,
  },
  usageHeading: {
    "zh-TW": () => "用法：",
    "en-US": () => "Usage:",
  },
  restoreNote: {
    "zh-TW": (start: string) => `還原前請先停止 API server（${start}），並關閉會啟動 MCP 的 Codex／Claude 對話。
還原會先取得獨佔鎖、自動備份目前的資料，並將資料庫升級至本版 schema；回傳新的 revision，重新啟動 server 後前端會重新讀取資料。
資料庫在同步資料夾、網路或外接磁碟，或檔案有其他硬連結時，不能還原舊版備份；請把 WORK_INTELLIGENCE_DB 設成本機資料夾裡的新檔案再還原。
An older backup cannot be restored over a database in a synced folder, on a network or external drive, or with other hard links; set WORK_INTELLIGENCE_DB to a new file in a local folder and restore there.`,
    "en-US": (
      start: string,
    ) => `Before restoring, stop the API server (${start}) and close Codex / Claude conversations that start MCP.
A restore first takes an exclusive lock, backs up the current data automatically and upgrades the database to this version's schema; it returns a new revision, and the web app reloads the data after the server is restarted.
An older backup cannot be restored over a database in a synced folder, on a network or external drive, or with other hard links; set WORK_INTELLIGENCE_DB to a new file in a local folder and restore there.`,
  },
  standaloneStartOr: {
    "zh-TW": () => "pnpm dev／pnpm start:server",
    "en-US": () => "pnpm dev / pnpm start:server",
  },
  backupKind: {
    "zh-TW": (kind: DatabaseBackupKind) => BACKUP_KINDS["zh-TW"][kind],
    "en-US": (kind: DatabaseBackupKind) => BACKUP_KINDS["en-US"][kind],
  },
  differenceValues: {
    "zh-TW": () => "--differences 只能指定一次，值是 newer、local 或 file。",
    "en-US": () => "--differences can be given once, as newer, local or file.",
  },
  differencesFound: {
    "zh-TW": (count: number) => `兩邊內容不同、無法判斷先後：${count} 筆（不算在上面的筆數裡）。`,
    "en-US": (count: number) =>
      `Records that differ on both sides with nothing to say which came later: ${count} (not in the counts above).`,
  },
  differencesTake: {
    "zh-TW": (take: "newer" | "local" | "file") =>
      ({
        newer: "全部用修改時間較新的一邊；時間未知的不處理。",
        local: "全部保留本機內容。",
        file: "全部換成檔案的內容。",
      })[take],
    "en-US": (take: "newer" | "local" | "file") =>
      ({
        newer: "All take the side changed later; those without a time are left.",
        local: "All keep the local content.",
        file: "All take the file's content.",
      })[take],
  },
  differencesLeft: {
    "zh-TW": () =>
      "沒有指定用哪一邊，所以都保留本機內容，下次匯入會再列出。加 --differences newer、local 或 file 全部選同一邊，或在 App 的匯入預覽逐筆選。",
    "en-US": () =>
      "No side was given, so the local content stays and the next import lists them again. Add --differences newer, local or file to choose one side for all, or choose one by one in the App's import preview.",
  },
  differencesTaken: {
    "zh-TW": (file: number, local: number, undecided: number) =>
      `內容不同的紀錄：換成檔案的 ${file} 筆、保留本機 ${local} 筆、沒選的 ${undecided} 筆（保留本機，下次匯入再列出）。`,
    "en-US": (file: number, local: number, undecided: number) =>
      `Records that differed: ${file} taken from the file, ${local} kept as here, ${undecided} not chosen (kept as here; the next import lists them again).`,
  },
  conflictCategory: {
    "zh-TW": (category: ProjectDataImportConflictCategory) => CONFLICT_CATEGORIES["zh-TW"][category],
    "en-US": (category: ProjectDataImportConflictCategory) => CONFLICT_CATEGORIES["en-US"][category],
  },
  backupListHeading: {
    "zh-TW": (automaticKeep: number, keep: number) =>
      `備份清單（每種各自計算份數：每日自動與專案資料匯入前各最多 ${automaticKeep} 份，手動、資料維護前、還原前與專案刪除前各最多 ${keep} 份，其他種類份數固定）：`,
    "en-US": (automaticKeep: number, keep: number) =>
      `Backups (each kind is counted on its own: up to ${automaticKeep} each of daily automatic and before project data import, up to ${keep} each of manual, before data maintenance, before a restore and before project deletion, a fixed number of the others):`,
  },
  noBackups: { "zh-TW": () => "目前沒有備份。", "en-US": () => "There are no backups yet." },
  backupTotal: {
    "zh-TW": (count: number, size: string) => `總計 ${count} 份，${size}。`,
    "en-US": (count: number, size: string) => `${count} backup(s) in total, ${size}.`,
  },
  asWithoutRead: {
    "zh-TW": (value: string) => `--as=${value} 前面沒有對應的 --read。`,
    "en-US": (value: string) => `--as=${value} has no matching --read before it.`,
  },
  readNeedsAsFirst: {
    "zh-TW": (text: string) => `--read 的原文 ${text} 後面要先接它的 --as。`,
    "en-US": (text: string) => `The --read text ${text} must be followed by its --as first.`,
  },
  badHex: {
    "zh-TW": (value: string) => `--read-hex=${value} 不是一段 UTF-8 文字的十六進位寫法。`,
    "en-US": (value: string) => `--read-hex=${value} is not the hexadecimal form of UTF-8 text.`,
  },
  readNeedsAs: {
    "zh-TW": (text: string) => `--read 的原文 ${text} 後面要接它的 --as。`,
    "en-US": (text: string) => `The --read text ${text} must be followed by its --as.`,
  },
  startedAfterCompleted: {
    "zh-TW": (id: string, startedAt: string | null, completedAt: string) =>
      `警告：Session ${id} 的開始時間 ${startedAt} 晚於完成時間 ${completedAt}；已照指定的時間存入，讀取時不把它當成開始時間。`,
    "en-US": (id: string, startedAt: string | null, completedAt: string) =>
      `Warning: Session ${id} starts at ${startedAt}, after it completes at ${completedAt}; stored as given, and it is not treated as the start time when read.`,
  },
  completedBeforeCreated: {
    "zh-TW": (id: string, completedAt: string, createdAt: string) =>
      `警告：Session ${id} 的完成時間 ${completedAt} 早於建立時間 ${createdAt}；已照指定的時間存入。`,
    "en-US": (id: string, completedAt: string, createdAt: string) =>
      `Warning: Session ${id} completes at ${completedAt}, before it was created at ${createdAt}; stored as given.`,
  },
  remapFormat: {
    "zh-TW": () => "--remap-root 需要 <舊路徑>=<新路徑>。",
    "en-US": () => "--remap-root needs <old path>=<new path>.",
  },
  restoreLocation: {
    "zh-TW": (path: string) =>
      `這份備份是舊版資料庫，還原時會更新到目前版本，但資料庫的位置（${path}）不能直接更新：它在同步資料夾、網路或外接磁碟，或檔案有其他硬連結。沒有變更資料庫。請先建立一個本機資料夾，把這份備份檔複製進去，把環境變數 WORK_INTELLIGENCE_DB 設成那個資料夾裡的另一個新檔案（例如 work-intelligence.sqlite），再對複製出來的備份檔執行還原指令；之後 API server 與 Agent 也要用同一個 WORK_INTELLIGENCE_DB。
This backup is an older database, and restoring it updates it to the current version, but a database cannot be updated at this location: it is in a synced folder, on a network or external drive, or the file has other hard links. The database was not changed. Create a local folder first, copy this backup file into it, set the environment variable WORK_INTELLIGENCE_DB to another, new file in that folder (for example work-intelligence.sqlite), and run the restore command on the copied backup; the API server and Agents then need the same WORK_INTELLIGENCE_DB.`,
    "en-US": () =>
      "This backup is an older database, and restoring it updates it to the current version, but a database cannot be updated at this location: it is in a synced folder, on a network or external drive, or the file has other hard links. The database was not changed. Create a local folder first, copy this backup file into it, set the environment variable WORK_INTELLIGENCE_DB to another, new file in that folder (for example work-intelligence.sqlite), and run the restore command on the copied backup; the API server and Agents then need the same WORK_INTELLIGENCE_DB.",
  },
  repairLocation: {
    "zh-TW": (path: string) =>
      `修正會一併更新資料庫，而這個資料庫的位置（${path}）不適合直接更新：它在同步資料夾、網路或外接磁碟，或檔案有其他硬連結。請先停止 API server、桌面 App 與 Agent，把資料庫檔案連同同名的 -wal 檔（如果有）複製到一個本機資料夾，把環境變數 WORK_INTELLIGENCE_DB 設成那份副本，再執行上面的修正指令；之後 API server 與 Agent 也要用同一個 WORK_INTELLIGENCE_DB。
The repair also updates the database, and this is not a place to update one: it is in a synced folder, on a network or external drive, or the file has other hard links. Stop the API server, the desktop App and Agents first, copy the database file, with the -wal file of the same name if there is one, to a local folder, set the environment variable WORK_INTELLIGENCE_DB to that copy, and run the repair command above; the API server and Agents then need the same WORK_INTELLIGENCE_DB.`,
    "en-US": () =>
      "The repair also updates the database, and this is not a place to update one: it is in a synced folder, on a network or external drive, or the file has other hard links. Stop the API server, the desktop App and Agents first, copy the database file, with the -wal file of the same name if there is one, to a local folder, set the environment variable WORK_INTELLIGENCE_DB to that copy, and run the repair command above; the API server and Agents then need the same WORK_INTELLIGENCE_DB.",
  },
  projectNotFound: {
    "zh-TW": (value: string) => `找不到專案「${value}」。`,
    "en-US": (value: string) => `Project "${value}" was not found.`,
  },
  projectNameNotUnique: {
    "zh-TW": (value: string) => `專案名稱「${value}」不唯一，請改用專案 id。`,
    "en-US": (value: string) => `The project name "${value}" is not unique; use the project id instead.`,
  },
  invalidJson: { "zh-TW": () => "匯入檔不是有效的 JSON。", "en-US": () => "The import file is not valid JSON." },
  replacedLocal: {
    "zh-TW": (count: number) => `取代本機過時決策：${count} 筆（以 Session 摘要的決策為準）`,
    "en-US": (count: number) =>
      `Outdated local decisions replaced: ${count} (the decisions in the Session summary take precedence)`,
  },
  importProjects: {
    "zh-TW": (names: readonly string[]) => `匯入專案：${names.join("、")}`,
    "en-US": (names: readonly string[]) => `Importing projects: ${names.join(", ")}`,
  },
  folderFound: { "zh-TW": () => "找到資料夾", "en-US": () => "folder found" },
  folderNotFound: { "zh-TW": () => "這台電腦找不到資料夾", "en-US": () => "folder not found on this computer" },
  projectLocation: {
    "zh-TW": (name: string, source: string, target: string, status: string) =>
      `位置：${name} | 匯出路徑 ${source} | 套用路徑 ${target} | ${status}`,
    "en-US": (name: string, source: string, target: string, status: string) =>
      `Location: ${name} | exported path ${source} | applied path ${target} | ${status}`,
  },
  projectDeletedHere: {
    "zh-TW": (name: string, id: string, count: number) =>
      `「${name}」已在這台永久刪除，${count} 筆不會匯入。要放回來，請加上 --take-back ${id}；單獨刪除的紀錄不會一起回來。`,
    "en-US": (name: string, id: string, count: number) =>
      `“${name}” was permanently deleted here; ${count} record(s) are not imported. To put it back, add --take-back ${id}; records deleted by themselves stay out.`,
  },
  deletedAlone: {
    "zh-TW": (count: number, kinds: readonly string[]) =>
      `單獨永久刪除的 ${count} 筆不會匯入，也不能放回：${kinds.join("、")}。`,
    "en-US": (count: number, kinds: readonly string[]) =>
      `${count} record(s) permanently deleted by themselves are not imported and cannot be put back: ${kinds.join(", ")}.`,
  },
  importCounts: {
    "zh-TW": (added: number, skipped: number, conflicts: number) =>
      `新增 ${added} 筆、略過 ${skipped} 筆、衝突 ${conflicts} 筆。`,
    "en-US": (added: number, skipped: number, conflicts: number) =>
      `${added} to add, ${skipped} to skip, ${conflicts} in conflict.`,
  },
  importDetails: {
    "zh-TW": (projects: number, sessions: number, knowledge: number) =>
      `明細：專案新增 ${projects}、Session 新增 ${sessions}、Knowledge 新增 ${knowledge}。`,
    "en-US": (projects: number, sessions: number, knowledge: number) =>
      `Details: ${projects} new project(s), ${sessions} new Session(s), ${knowledge} new Knowledge item(s).`,
  },
  strategy: {
    "zh-TW": (newerWins: boolean) => `合併策略：${newerWins ? "較新者優先" : "只新增"}`,
    "en-US": (newerWins: boolean) => `Merge strategy: ${newerWins ? "newer wins" : "add only"}`,
  },
  importChanges: {
    "zh-TW": (updates: number, kept: number, renumbered: number) =>
      `將以匯入資料更新 ${updates} 筆、保留本機 ${kept} 筆、知識頁版本重新編號 ${renumbered} 筆。`,
    "en-US": (updates: number, kept: number, renumbered: number) =>
      `${updates} will be updated from the imported data, ${kept} local ones kept, ${renumbered} knowledge page version(s) renumbered.`,
  },
  notCarried: {
    "zh-TW": (count: number, kinds: readonly string[]) =>
      `1.8 起不再匯入的資料：${count} 筆不帶入（${kinds.join("、")}）。報告可以重新產生；要保留手動改過的報告，請改用完整備份還原。`,
    "en-US": (count: number, kinds: readonly string[]) =>
      `No longer imported since 1.8: ${count} record(s) left out (${kinds.join(", ")}). Reports can be generated again; to keep a report you edited by hand, restore a full backup instead.`,
  },
  conventionsWithdrawn: {
    "zh-TW": (count: number) =>
      `專案慣例：${count} 筆不會保留（超過每個專案 5 筆上限、已封存、需要複查，或匯入的版本改了標題或內文），會以一般 Knowledge 匯入。`,
    "en-US": (count: number) =>
      `Project conventions: ${count} will not be kept (over the limit of 5 per project, archived, needing review, or the imported version changed the title or body) and will be imported as ordinary Knowledge.`,
  },
  conventionsBrought: {
    "zh-TW": (count: number) => `專案慣例：${count} 筆在匯入檔裡是專案慣例，匯入後在這台也是。`,
    "en-US": (count: number) =>
      `Project conventions: ${count} from the import file will be project conventions on this computer too.`,
  },
  conventionsKeptLocal: {
    "zh-TW": (count: number) =>
      `專案慣例：${count} 筆與匯入檔不同，保留這台的設定（你在其中一台取消、封存或取代過、在這台被指出矛盾過、兩台的標題或內文不同、已封存、需要複查，或這台已有 5 筆）。`,
    "en-US": (count: number) =>
      `Project conventions: ${count} differ from the import file and stay as they are on this computer (unmarked, archived or replaced by you on one of the computers, contradicted on this one, another title or body, archived, needing review, or 5 already here).`,
  },
  knowledgeForks: {
    "zh-TW": (count: number) =>
      `規則分岔：匯入後有 ${count} 筆 Knowledge 被不只一條規則取代；這些規則都保留有效，請到待處理清單決定。`,
    "en-US": (count: number) =>
      `Rules replaced more than once: after the import, ${count} Knowledge item(s) have several replacements. All of them stay in effect; decide in the pending list.`,
  },
  knowledgeSessionCleared: {
    "zh-TW": (count: number) =>
      `Knowledge 的 Session 引用：${count} 筆引用其他專案或不存在的 Session，只移除引用（最後確認的 Session 連同確認時間），Knowledge 照常匯入（與升級到 1.8 相同）。`,
    "en-US": (count: number) =>
      `Session references of Knowledge: ${count} refer to another project's Session or one that does not exist; only the reference is removed (the last confirmed Session with its confirmation time) and the Knowledge is imported as usual (the same as upgrading to 1.8).`,
  },
  unreadableCells: {
    "zh-TW": (count: number) =>
      `損壞的內容：匯入檔有 ${count} 處讀不出來，照原文匯入並標示；同一筆的其他內容不受影響。`,
    "en-US": (count: number) =>
      `Damaged values: ${count} in the import file cannot be read; they are imported as they are and marked. The rest of their records is not affected.`,
  },
  unreadableReplaced: {
    "zh-TW": (count: number) =>
      `這台電腦有 ${count} 處損壞、讀不出來的內容，會改用匯入檔的內容；原文留在歷程或這次匯入的紀錄裡。`,
    "en-US": (count: number) =>
      `Damaged values on this computer: ${count} that cannot be read are replaced with the file's; their text is kept in the history or in the record of this import.`,
  },
  autoRemap: {
    "zh-TW": (from: string, to: string, snapshots: number) =>
      `自動沿用本機路徑：${from} → ${to}（handoff 路徑 ${snapshots} 筆）`,
    "en-US": (from: string, to: string, snapshots: number) =>
      `Local path kept automatically: ${from} → ${to} (${snapshots} handoff path(s))`,
  },
  conflictGroup: {
    "zh-TW": (category: string, table: string, count: number, reason: string, samples: readonly string[]) =>
      `衝突（${category}）：${table} ${count} 筆：${reason}（例：${samples.join("、")}）`,
    "en-US": (category: string, table: string, count: number, reason: string, samples: readonly string[]) =>
      `Conflict (${category}): ${table} ${count}: ${reason} (e.g. ${samples.join(", ")})`,
  },
  askLocation: {
    "zh-TW": (name: string, path: string) => `找不到「${name}」的資料夾（${path}）。輸入新位置，直接按 Enter 略過：`,
    "en-US": (name: string, path: string) =>
      `The folder of "${name}" (${path}) was not found. Type the new location, or press Enter to skip: `,
  },
  importNeedsTerminal: {
    "zh-TW": () => "匯入前必須互動確認；非互動環境請加上 --dry-run，並在互動終端重新執行正式匯入。",
    "en-US": () =>
      "An import must be confirmed interactively; in a non-interactive environment add --dry-run, and run the real import again in an interactive terminal.",
  },
  confirmImport: {
    "zh-TW": () => "新專案會以暫停狀態加入；確認合併匯入？輸入 yes 繼續：",
    "en-US": () => "New projects are added as paused; merge-import now? Type yes to continue: ",
  },
  deleteNeedsTerminal: {
    "zh-TW": () => "刪除備份前必須互動確認；請在互動終端重新執行。",
    "en-US": () => "Deleting a backup must be confirmed interactively; run this again in an interactive terminal.",
  },
  aboutToDelete: {
    "zh-TW": (fileName: string, kind: string) => `即將刪除備份：${fileName}（${kind}）。`,
    "en-US": (fileName: string, kind: string) => `About to delete the backup: ${fileName} (${kind}).`,
  },
  lastBackup: {
    "zh-TW": () => "警告：這是目前唯一列出的備份；刪除後將沒有可供還原的備份。",
    "en-US": () => "Warning: this is the only backup listed; once it is deleted there is no backup to restore from.",
  },
  confirmDelete: {
    "zh-TW": () => "這會永久刪除備份檔。輸入 yes 確認：",
    "en-US": () => "This permanently deletes the backup file. Type yes to confirm: ",
  },
  followedItems: {
    "zh-TW": (count: number, apply: boolean) =>
      `另外${apply ? "" : "會"}更新${apply ? "了" : ""} ${count} 項摘要內容：這些是現行未結事項（或決策）在 sessions.work_summary_json 裡的同一段文字，只套用憑證規則。`,
    "en-US": (count: number, apply: boolean) =>
      `In addition, ${count} summary item(s) ${apply ? "were" : "would be"} updated: they are the same text as current open items (or decisions) inside sessions.work_summary_json, and only the credential rules are applied.`,
  },
  listedBlocksKept: {
    "zh-TW": (count: number) =>
      `${count} 筆現行項目含私密區塊，這次沒有處理。要一起整理，請把 sessions.work_summary_json 加進 --field。`,
    "en-US": (count: number) =>
      `${count} current item(s) contain private blocks and were not processed this time. To tidy them too, add sessions.work_summary_json to --field.`,
  },
  followedRows: {
    "zh-TW": (count: number, apply: boolean) =>
      `${count} 筆現行未結事項（或決策）${apply ? "" : "會"}跟著摘要一起更新。`,
    "en-US": (count: number, apply: boolean) =>
      `${count} current open item(s) (or decision(s)) ${apply ? "were" : "would be"} updated along with the summary.`,
  },
  unpairedTags: {
    "zh-TW": (count: number) => `${count} 筆含未成對的私密標籤，無法判定範圍，沒有處理。`,
    "en-US": (count: number) =>
      `${count} item(s) contain unpaired private tags, so their extent cannot be told; they were not processed.`,
  },
  errorLine: {
    "zh-TW": (message: string) => `錯誤：${message}`,
    "en-US": (message: string) => `Error: ${message}`,
  },
  noArguments: {
    "zh-TW": (command: string) => `${command} 不接受參數。`,
    "en-US": (command: string) => `${command} takes no arguments.`,
  },
  projectionsUsage: {
    "zh-TW": (command: string) => `投影管理只接受 \`${command} rebuild [名稱]\`。`,
    "en-US": (command: string) => `Projections accept only \`${command} rebuild [name]\`.`,
  },
  noProjections: {
    "zh-TW": () => "這個版本沒有投影可重建。",
    "en-US": () => "This version has no projection to rebuild.",
  },
  projectionRebuilt: {
    "zh-TW": (name: string) => `投影 ${name} 已重建。`,
    "en-US": (name: string) => `Projection ${name} was rebuilt.`,
  },
  projectionNewer: {
    "zh-TW": (name: string) => `投影 ${name} 由較新版本建立，沒有變更；請用較新的版本重建。`,
    "en-US": (name: string) =>
      `Projection ${name} was built by a newer version and is unchanged; rebuild it with the newer version.`,
  },
  maintained: {
    "zh-TW": (file: string, sessions: number, knowledge: number, chunks: number, paths: number) =>
      `維護完成：備份 ${file}；重新索引 ${sessions} 筆 Session、${knowledge} 筆 Knowledge，共 ${chunks} 個搜尋段落與 ${paths} 個路徑。`,
    "en-US": (file: string, sessions: number, knowledge: number, chunks: number, paths: number) =>
      `Maintenance complete: backup ${file}; reindexed ${sessions} Session(s) and ${knowledge} Knowledge item(s), ${chunks} search passage(s) and ${paths} path(s) in total.`,
  },
  maintenanceRecorded: {
    "zh-TW": () => "doctor 已記錄最近一次維護結果。",
    "en-US": () => "The result of this maintenance is recorded for doctor.",
  },
  repairUsage: {
    "zh-TW": (command: string) => `用法：${command} ["--read=<原文>" "--as=<時間>" ...]（每個 --read 後緊接它的 --as）`,
    "en-US": (command: string) =>
      `Usage: ${command} ["--read=<stored text>" "--as=<time>" ...] (each --read is followed directly by its --as)`,
  },
  rewrittenHeading: {
    "zh-TW": () => "升級改寫的時間（欄位與筆數）：",
    "en-US": () => "Times rewritten by the upgrade (column and row count):",
  },
  rewrittenUnreadable: {
    "zh-TW": () => "升級改寫了哪些時間的紀錄讀不出來，不知道改了幾筆；這不代表沒有改。",
    "en-US": () =>
      "The record of which times the upgrade rewrote cannot be read, so how many is unknown. That does not mean there were none.",
  },
  upgraded: {
    "zh-TW": () => "升級完成；重新啟動 Work Intelligence 即可使用。",
    "en-US": () => "Upgrade complete; restart Work Intelligence to use it.",
  },
  nothingToRepair: {
    "zh-TW": () => "沒有升級無法保存的時間；重新啟動 Work Intelligence 即可完成升級。",
    "en-US": () => "There is no time the upgrade cannot store; restart Work Intelligence to finish the upgrade.",
  },
  remainingTimes: {
    "zh-TW": (partial: boolean) =>
      `${partial ? "指定的時間仍未涵蓋全部；" : ""}升級無法保存下列時間（沒有變更檔案）。同一段原文在每個欄位都會存成同一個時間：`,
    "en-US": (partial: boolean) =>
      `${partial ? "The given times do not cover everything yet. " : ""}The upgrade cannot store the following times (no file was changed). The same stored text becomes the same time in every column:`,
  },
  redactForms: {
    "zh-TW": (command: string) => `敏感資料整理只接受 \`${command} [--dry-run]\` 或 \`${command} --apply\`。`,
    "en-US": (command: string) =>
      `Sensitive data cleanup accepts only \`${command} [--dry-run]\` or \`${command} --apply\`.`,
  },
  givenOnce: {
    "zh-TW": (name: string) => `${name} 只能指定一次。`,
    "en-US": (name: string) => `${name} can be given only once.`,
  },
  scopeNeedsCleanup: {
    "zh-TW": () => "範圍參數只用於私密區塊整理，請加上 --private-blocks。",
    "en-US": () => "Scope options are only for private block cleanup; add --private-blocks.",
  },
  cleanupNeedsScope: {
    "zh-TW": () => "私密區塊整理需要範圍：--all、--project、--session、--before 或 --field 至少一項。",
    "en-US": () =>
      "Private block cleanup needs a scope: at least one of --all, --project, --session, --before or --field.",
  },
  blockEntry: {
    "zh-TW": (sessionId: string | undefined, recordId: string, field: string, blocks: number, rows: number) =>
      `  ${sessionId ?? `（不屬於 Session）${recordId}`} ${field}：${blocks} 個區塊、${rows} 列`,
    "en-US": (sessionId: string | undefined, recordId: string, field: string, blocks: number, rows: number) =>
      `  ${sessionId ?? `(not part of a Session) ${recordId}`} ${field}: ${blocks} block(s), ${rows} row(s)`,
  },
  blocksMasked: {
    "zh-TW": (total: number) => `私密區塊整理完成：遮蔽 ${total} 個區塊。已遮蔽的內容無法復原，只能從整理前備份取回。`,
    "en-US": (total: number) =>
      `Private block cleanup complete: ${total} block(s) masked. Masked content cannot be undone; it can only be recovered from the backup made before the cleanup.`,
  },
  blocksPreview: {
    "zh-TW": (total: number) =>
      `唯讀預覽：範圍內有 ${total} 個以文字保存的 <private> 區塊；加上 --apply 才會遮蔽，遮蔽後無法復原。`,
    "en-US": (total: number) =>
      `Read-only preview: ${total} <private> block(s) stored as text are in scope; they are masked only with --apply, and masking cannot be undone.`,
  },
  redactionSummary: {
    "zh-TW": (apply: boolean, sessions: number, counts: readonly string[]) =>
      `${apply ? "整理完成" : "唯讀預覽"}：涉及 ${sessions} 筆 Session；各類型遮蔽數量：${counts.join("、") || "0"}。`,
    "en-US": (apply: boolean, sessions: number, counts: readonly string[]) =>
      `${apply ? "Cleanup complete" : "Read-only preview"}: ${sessions} Session(s) involved; masked count by type: ${counts.join(", ") || "0"}.`,
  },
  olderItemsKept: {
    "zh-TW": () =>
      "清單裡已退出的舊項目這次沒有處理；摘要整理過後，跨項區塊的中段就認不出來。要一起整理，請在同一次把 outstanding_items.text、session_decisions.text 加進 --field。",
    "en-US": () =>
      "Older items that have left the lists were not processed this time; once a summary is tidied, the middle part of a block that spans items can no longer be recognized. To tidy them too, add outstanding_items.text and session_decisions.text to --field in the same run.",
  },
  fileRewritten: {
    "zh-TW": () => "資料庫檔案已重寫，遮蔽掉的內容已從資料庫檔案中清除（備份與匯出檔除外）。",
    "en-US": () =>
      "The database file was rewritten; the masked content is no longer in it (backups and exports are not covered).",
  },
  fileNotRewritten: {
    "zh-TW": (command: string) =>
      `資料列已遮蔽。檔案整理沒有完成，先前刪改留下的空間可能仍有舊內容；請騰出約資料庫大小兩倍的磁碟空間後執行 ${command}。`,
    "en-US": (command: string) =>
      `The rows are masked. The file could not be rewritten, so space left by earlier changes may still hold old content; free about twice the database's size on disk, then run ${command}.`,
  },
  cleanupBackup: {
    "zh-TW": (file: string) =>
      `整理前備份：${file}。這份備份與更早的備份、匯出檔仍可能保留原始文字；確認不需要後請自行刪除。`,
    "en-US": (file: string) =>
      `Backup before cleanup: ${file}. This backup, and older backups and exports, may still keep the original text; delete them yourself once you no longer need them.`,
  },
  backedUp: {
    "zh-TW": (file: string, keep: number, automaticKeep: number) =>
      `已備份：${file}（手動保留 ${keep} 份、自動保留 ${automaticKeep} 份）`,
    "en-US": (file: string, keep: number, automaticKeep: number) =>
      `Backed up: ${file} (keeping ${keep} manual and ${automaticKeep} automatic)`,
  },
  backupNotFound: { "zh-TW": () => "找不到這份備份。", "en-US": () => "That backup was not found." },
  deletionCancelled: {
    "zh-TW": () => "已取消刪除，備份仍保留。",
    "en-US": () => "Deletion cancelled; the backup is kept.",
  },
  deleted: {
    "zh-TW": (file: string, kind: string) => `已刪除：${file}（${kind}）。`,
    "en-US": (file: string, kind: string) => `Deleted: ${file} (${kind}).`,
  },
  invalidBackupName: { "zh-TW": () => "備份檔名無效。", "en-US": () => "The backup file name is not valid." },
  backupForms: {
    "zh-TW": (command: string) => `備份管理只接受 \`${command}\` 或 \`${command} --delete <檔名>\`。`,
    "en-US": (command: string) =>
      `Backup management accepts only \`${command}\` or \`${command} --delete <file name>\`.`,
  },
  unexpected: {
    "zh-TW": (command: string, argument: string) => `${command} 不接受參數：${argument}`,
    "en-US": (command: string, argument: string) => `${command} takes no arguments: ${argument}`,
  },
  unknownArgument: {
    "zh-TW": (argument: string) => `看不懂的參數：${argument}`,
    "en-US": (argument: string) => `Unknown argument: ${argument}`,
  },
  allWithProject: {
    "zh-TW": () => "--all 與 --project 不能同時使用。",
    "en-US": () => "--all and --project cannot be used together.",
  },
  noProjects: {
    "zh-TW": () => "沒有可以匯出的專案。",
    "en-US": () => "There is no project to export.",
  },
  exportedJson: {
    "zh-TW": (target: string, size: string) => `已匯出到 ${target}（${size} MiB）。JSON 未加密，請妥善保管。`,
    "en-US": (target: string, size: string) =>
      `Exported to ${target} (${size} MiB). The JSON is not encrypted; keep it safe.`,
  },
  exportedUnreadable: {
    "zh-TW": (count: number) =>
      `損壞的內容：匯出的資料有 ${count} 處讀不出來，檔案照原文帶著（憑證一樣會遮蔽），不會當成空白。`,
    "en-US": (count: number) =>
      `Damaged values: ${count} in the exported data cannot be read; the file carries their text as it is, with credentials masked as usual, and does not show them as empty.`,
  },
  exportPathRequired: {
    "zh-TW": () => "請指定匯出檔案的路徑。",
    "en-US": () => "Give the path of the export file.",
  },
  exportedDatabase: {
    "zh-TW": (target: string, size: string) =>
      `已匯出到 ${target}（${size} MB）。這個檔案包含全部工作記錄，請妥善保管。`,
    "en-US": (target: string, size: string) =>
      `Exported to ${target} (${size} MB). This file contains all your work records; keep it safe.`,
  },
  projectAndStrategyOnce: {
    "zh-TW": () => "--project 與 --strategy 各只能指定一次。",
    "en-US": () => "--project and --strategy can each be given only once.",
  },
  strategyValues: {
    "zh-TW": () => "--strategy 只接受 merge 或 newer-wins。",
    "en-US": () => "--strategy accepts only merge or newer-wins.",
  },
  importFileRequired: {
    "zh-TW": () => "請指定要匯入的 JSON 檔案。",
    "en-US": () => "Give the JSON file to import.",
  },
  importFileTooLarge: {
    "zh-TW": (mebibytes: number) => `匯入檔不可超過 ${mebibytes} MiB。`,
    "en-US": (mebibytes: number) => `The import file cannot be larger than ${mebibytes} MiB.`,
  },
  locationSkipped: {
    "zh-TW": (name: string) => `略過「${name}」：選擇的位置不是可用資料夾。`,
    "en-US": (name: string) => `Skipping "${name}": the chosen location is not a usable folder.`,
  },
  previewOnly: {
    "zh-TW": () => "僅預覽，資料沒有變更。",
    "en-US": () => "Preview only; no data was changed.",
  },
  imported: {
    "zh-TW": (added: number, updated: number, kept: number, skipped: number, conflicts: number) =>
      `匯入完成：新增 ${added} 筆，更新 ${updated} 筆，保留本機 ${kept} 筆，略過 ${skipped} 筆，衝突 ${conflicts} 筆。`,
    "en-US": (added: number, updated: number, kept: number, skipped: number, conflicts: number) =>
      `Import complete: ${added} added, ${updated} updated, ${kept} local kept, ${skipped} skipped, ${conflicts} in conflict.`,
  },
  importBackup: {
    "zh-TW": (file: string) => `匯入前的資料已備份為 ${file}。`,
    "en-US": (file: string) => `The data from before the import was backed up as ${file}.`,
  },
  importedPaused: {
    "zh-TW": () => "新匯入的專案已暫停；確認專案路徑後，可在「管理」打開專案，把「要不要記錄」改成「記錄中」。",
    "en-US": () =>
      "Newly imported projects are paused; after checking the project path, open the project under Manage and switch it to Recording.",
  },
  importChangedNothing: {
    "zh-TW": () => "資料沒有變更，也沒有建立備份。",
    "en-US": () => "No data was changed and no backup was made.",
  },
  importCancelled: {
    "zh-TW": () => "已取消匯入，資料沒有變更。",
    "en-US": () => "Import cancelled; no data was changed.",
  },
  restoreFileRequired: {
    "zh-TW": () => "請指定要還原的檔案。",
    "en-US": () => "Give the file to restore.",
  },
  safetyBackup: {
    "zh-TW": (path: string) => `已先備份原本的資料：${path}`,
    "en-US": (path: string) => `The previous data was backed up first: ${path}`,
  },
  sideFilesRenamed: {
    "zh-TW": (path: string) => `資料庫的位置沒有資料庫檔案，只有殘留的 -journal 等檔案，已原樣改名（例如：${path}）`,
    "en-US": (path: string) =>
      `There was no database file at the database location, only leftover files such as -journal; they were renamed as they are (for example: ${path})`,
  },
  previousRenamed: {
    "zh-TW": (path: string) => `原本的資料庫讀不出來，或旁邊有沒有完成的變更，已原樣改名為：${path}`,
    "en-US": (path: string) =>
      `The previous database could not be read, or had an unfinished change beside it; it was renamed as it is to: ${path}`,
  },
  restored: {
    "zh-TW": (projects: number, sessions: number, schema: number) =>
      `已還原 ${projects} 個專案、${sessions} 筆 Session（schema 版本 ${schema}）。`,
    "en-US": (projects: number, sessions: number, schema: number) =>
      `Restored ${projects} project(s) and ${sessions} Session(s) (schema version ${schema}).`,
  },
  remapped: {
    "zh-TW": (projects: number, handoffs: number) => `已更新 ${projects} 個專案路徑、${handoffs} 個 handoff 路徑。`,
    "en-US": (projects: number, handoffs: number) =>
      `Updated ${projects} project path(s) and ${handoffs} handoff path(s).`,
  },
  restoredViolations: {
    "zh-TW": (count: number) => `備份裡原本就有 ${count} 筆資料指向不存在的項目，已照原樣還原。`,
    "en-US": (count: number) =>
      `The backup already had ${count} row(s) pointing to an item that does not exist; they were restored as they were.`,
  },
  restoreDone: {
    "zh-TW": () => "完成。重新啟動 API server 與 Agent 對話即可使用。",
    "en-US": () => "Done. Restart the API server and Agent conversations to use it.",
  },
  unknownCommand: {
    "zh-TW": (command: string) => `未知的指令：${command}`,
    "en-US": (command: string) => `Unknown command: ${command}`,
  },
} satisfies TextTable;
