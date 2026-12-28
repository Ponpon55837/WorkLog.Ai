import type { DatabaseInitializationErrorCode } from "@work-intelligence/schema";
import { isSideFileName } from "@work-intelligence/shared/sqlite-side-files";
import type { OperationKind } from "../operations/journal-record.js";
import { formatMessage, shellMessages, type ShellLocale } from "./i18n.js";
import type {
  BackupProblem,
  RestoreBackupLabel,
  RestoreBusyDetail,
  RestoreComparison,
  RestoreNotComparedReason,
  RestorePickResult,
  RestoreRunResult,
} from "./restore-types.js";

export interface RestoreMessages {
  readonly heading: string;
  readonly intro: string;
  readonly listHeading: string;
  readonly loading: string;
  readonly noBackups: string;
  readonly noDatabase: string;
  readonly folderUnreadable: string;
  readonly listFailed: string;
  readonly chooseFile: string;
  readonly refresh: string;
  readonly restore: string;
  readonly restoring: string;
  readonly labels: Readonly<Record<RestoreBackupLabel, string>>;
  readonly factTime: string;
  readonly factSize: string;
  readonly factVersion: string;
  readonly factContent: string;
  readonly unknownTime: string;
  readonly problems: Readonly<Record<BackupProblem, string>>;
  readonly newerSchemaWithVersion: string;
  readonly agentsRunning: string;
  readonly pickCancelled: string;
  readonly pickFailed: string;
  readonly expired: string;
  readonly cancelled: string;
  /** What the busy sentences say to do again once the other work is over. */
  readonly busyRetry: string;
  readonly busyOperation: string;
  readonly busyActivity: string;
  readonly busyPageAction: string;
  readonly busyUnknown: string;
  readonly busyOperationNamed: string;
  readonly operations: Readonly<Record<OperationKind, string>>;
  readonly locked: string;
  readonly noSpace: string;
  readonly verifyFailed: string;
  readonly sameFile: string;
  /** The database or the backup changed after it was compared with the confirmation on screen (#568). */
  readonly previewChanged: string;
  /** The backup would be upgraded, and the storage policy does not allow that where the database is (#666). */
  readonly migrationBlocked: string;
  readonly noDatabaseToRestore: string;
  readonly failed: string;
  /** Why storage stopped on the backup's copy, by its code; the sentence about the database in use is added after. */
  readonly stopped: Readonly<Record<DatabaseInitializationErrorCode, string>>;
  readonly notRunning: string;
  readonly dataIntact: string;
  readonly outcomeUnknown: string;
  readonly startFailed: string;
  /** The previous database could not be read and was renamed, unchanged, instead of backed up (#677). */
  readonly startFailedKept: string;
  /** Only side files were at the database's name, and they were renamed, unchanged. */
  readonly startFailedKeptSideFiles: string;
  /** The restore was refused and the files moved aside could not go back under their own name. */
  readonly failedKept: string;
  readonly done: string;
  readonly doneNoSafety: string;
  readonly doneKept: string;
  readonly doneKeptSideFiles: string;
  readonly pickTitle: string;
  readonly pickFilter: string;
  readonly confirmTitle: string;
  readonly confirmMessage: string;
  readonly confirmDetail: string;
  readonly confirmDetailNoDatabase: string;
  /** While the backup and the current database are compared, before the confirmation (#568). */
  readonly comparing: string;
  readonly comparisonOnlyCurrent: string;
  readonly comparisonOnlyBackup: string;
  readonly comparisonStateChanged: string;
  readonly comparisonScope: string;
  readonly comparisonUnavailable: string;
  readonly comparisonReasons: Readonly<Record<RestoreNotComparedReason, string>>;
  readonly comparisonUnchecked: string;
  readonly confirmButton: string;
  readonly cancelButton: string;
  readonly relocateTitle: string;
  readonly relocateMessage: string;
  readonly relocateDetail: string;
  readonly relocateDetailPartial: string;
  readonly relocateChoose: string;
  readonly relocateChooseAnother: string;
  readonly relocateSkip: string;
  readonly relocateFolderTitle: string;
  readonly relocateNoMatch: string;
  readonly confirmRemapLine: string;
  readonly doneViolations: string;
  readonly doneRemapped: string;
  /** The way out of `migrationBlocked` (#666), named as the App names it for a database. */
  readonly toLocal: string;
  readonly toLocalConfirmMessage: string;
  readonly toLocalConfirmDetail: string;
  readonly toLocalDone: string;
  /** The backup holds times this version cannot keep: `{copy}` is it as it was, copied to be repaired. */
  readonly toLocalKept: string;
}

const TO_LOCAL_ZH = shellMessages("zh-TW").actionCopyAndMigrate;
const TO_LOCAL_EN = shellMessages("en").actionCopyAndMigrate;

const zhTW: RestoreMessages = {
  heading: "從備份還原",
  intro:
    "用一份備份取代目前的資料。還原前 App 會先自動備份目前的資料；目前的資料庫讀不出來時（例如旁邊有沒有完成的變更），改成把它原樣改名保留在同一個資料夾。如果還原沒有成功，目前的資料庫會留在原位；萬一沒能放回原位，App 會告訴你它現在的檔名。還原時服務會短暫重新啟動。",
  listHeading: "可用的備份",
  loading: "正在讀取備份…",
  noBackups: "這個資料庫還沒有備份。你也可以選擇其他位置的備份檔。",
  noDatabase: "尚未設定資料庫，沒有可以還原的目標。",
  folderUnreadable: "無法讀取備份資料夾。你仍可選擇其他位置的備份檔。",
  listFailed: "無法讀取備份清單，請稍後再試。",
  chooseFile: "選擇備份檔…",
  refresh: "重新整理",
  restore: "還原這份備份…",
  restoring: "正在還原…",
  labels: {
    automatic: "自動備份",
    manual: "手動備份",
    migration: "升級前備份",
    deletion: "刪除前備份",
    session_deletion: "刪除 Session 前備份",
    maintenance: "維護前備份",
    import: "匯入前備份",
    picked: "你選擇的檔案",
  },
  factTime: "備份時間",
  factSize: "大小",
  factVersion: "資料庫版本 {version}",
  factContent: "{projects} 個專案、{sessions} 筆 Session",
  unknownTime: "不明",
  problems: {
    "newer-schema": "這份備份來自較新版本的 Work Intelligence，這個版本還不能使用。請先更新 App。",
    "not-database": "這不是 Work Intelligence 的資料庫檔案。",
    corrupt: "這份備份已損壞（完整性檢查沒有通過），無法還原。",
    unreadable: "無法讀取這個檔案，請確認檔案的存取權限。",
    missing: "找不到這個檔案，它可能已被移動或刪除。",
  },
  newerSchemaWithVersion: "這份備份使用較新的資料庫版本（{version}），這個版本的 App 還不能使用。請先更新 App 再還原。",
  agentsRunning: "請先關閉 Claude Code / Codex 等 Agent 再還原。它們開著時可能仍在使用資料庫，還原不會開始。",
  pickCancelled: "已取消，沒有變更。",
  pickFailed: "無法檢查這個檔案，沒有變更任何資料。",
  expired: "這份備份的選擇已過期，請重新整理清單後再選一次。沒有變更任何資料。",
  cancelled: "已取消，沒有變更任何資料。",
  busyRetry: "還原",
  busyOperation: "App 正在處理另一項操作，請等它完成後再{retry}。",
  busyOperationNamed: "App 正在{what}，請等它完成後再{retry}。沒有變更任何資料。",
  busyActivity: "Dashboard 正在匯入、備份或匯出資料，請等它完成後再{retry}。沒有變更任何資料。",
  busyPageAction: "這個視窗正在進行另一項操作，請等它完成後再{retry}。沒有變更任何資料。",
  busyUnknown: "暫時無法確認 Dashboard 是否正在處理資料，請稍後再試。沒有變更任何資料。",
  operations: {
    takeover: "啟動服務",
    "change-port": "變更連接埠",
    "change-db": "變更資料庫",
    "apply-agent": "設定 Agent",
    restart: "重新啟動服務",
    restore: "還原備份",
    maintenance: "整理資料庫",
    "legacy-disable": "停用舊的登入服務",
  },
  locked:
    "無法取代資料庫檔案：它可能正被其他程式鎖定（例如防毒軟體、雲端同步或檔案總管的預覽），或目前的使用者沒有寫入它的權限。原本的資料庫沒有任何變更。請暫時關閉這些程式、確認資料庫檔案與它旁邊的鎖檔可以寫入後，再試一次。",
  noSpace: "磁碟空間不足，無法還原。原本的資料庫沒有任何變更。請釋出空間後再試。",
  verifyFailed: "還原用的副本在升級後沒有通過檢查，所以沒有取代目前的資料庫。請改用其他備份。",
  sameFile: "這個檔案就是目前使用的資料庫，不需要還原。",
  migrationBlocked: `這份備份是舊版資料庫，還原時會更新到目前版本；但目前資料庫的位置（例如同步資料夾、網路或外接磁碟，或檔案有其他硬連結）不能直接更新資料庫。可以按「${TO_LOCAL_ZH}」：App 會把這份備份還原成本機的新資料庫，再改用它。`,
  noDatabaseToRestore: "尚未設定資料庫，無法還原。",
  failed: "還原沒有成功。原本的資料庫沒有任何變更。",
  stopped: {
    DATABASE_SCHEMA_VERSION_TOO_NEW: "這份備份來自較新版本的 Work Intelligence，這個版本還不能使用。請先更新 App。",
    DATABASE_SCHEMA_VERSION_INVALID: "這份備份的版本記錄無效，請改選另一份備份。",
    DATABASE_MIGRATION_BACKUP_FAILED: "沒有辦法把這份備份更新到目前版本，請改選另一份備份。",
    DATABASE_MIGRATION_FAILED: "沒有辦法把這份備份更新到目前版本，請改選另一份備份。",
    DATABASE_UNREADABLE_TIMES:
      "這份備份含有目前版本讀不懂的時間，要先修正才能還原。你可以改選另一份備份；要用這一份，請把備份檔複製到本機資料夾，把環境變數 WORK_INTELLIGENCE_DB 設成那份副本，用 repair-instants 填入那些時間代表的正確時間（需要開發者工具，完成時會一併更新副本），再回到這裡按「選擇備份檔…」還原那份副本。",
    DATABASE_TEXT_ENCODING_UNSUPPORTED: "這份備份的文字編碼不支援，請改選另一份備份。",
    DATABASE_BUSY: "其他程式正在使用檔案，請稍後再試。",
    DATABASE_READ_ONLY: "沒有辦法寫入還原用的暫存檔，請確認資料夾權限。",
    DATABASE_DISK_FULL: "磁碟空間不足，請釋出空間後再試。",
    DATABASE_UPGRADE_REVOKED: "還原被中斷，請再試一次。",
    DATABASE_UPGRADE_UNCONFIRMED: "還原被中斷，請再試一次。",
    DATABASE_FILE_MISSING: "找不到這份備份檔，它可能已被移動或刪除。",
    DATABASE_NEEDS_RECOVERY: "這份備份有沒寫完的變更，請改選另一份備份。",
    NODE_SQLITE_UNSUPPORTED: "程式的執行環境太舊，請重新安裝 App。",
  },
  notRunning: "服務目前沒有執行。請到「狀態」分頁按「重試」，或再試一次還原。",
  dataIntact: "原本的資料庫沒有任何變更。",
  previewChanged: "比較之後，目前的資料或備份檔有變動，所以沒有還原。請重新選擇備份並確認。",
  outcomeUnknown:
    "還原沒有回報結果，無法確定資料庫目前是原本的資料還是還原後的資料。還原前 App 會先自動備份目前的資料，那份備份應該在備份資料夾中（可在這一頁的清單看到最新的備份）。目前的資料庫讀不出來時不會有這份備份：它會原樣改名，留在資料庫旁，名稱含「.replaced-」。請先確認資料是否正常，需要的話可以再選一份備份重新還原。",
  startFailed:
    "備份已還原，但服務沒能用還原後的資料啟動。還原前的資料已備份為「{safety}」，仍在備份資料夾中。請到「狀態」分頁查看，或選擇另一份備份還原。",
  startFailedKept:
    "備份已還原，但服務沒能用還原後的資料啟動。原本的資料庫讀不出來，或旁邊有沒有完成的變更，所以沒有另外備份；它已原樣改名為「{kept}」，留在同一個資料夾。請到「狀態」分頁查看，或選擇另一份備份還原。",
  startFailedKeptSideFiles:
    "備份已還原，但服務沒能用還原後的資料啟動。原本資料庫的位置沒有資料庫檔案，只有殘留的「-journal」等檔案；它們已原樣改名（例如「{kept}」），留在同一個資料夾。請到「狀態」分頁查看，或選擇另一份備份還原。",
  failedKept:
    "還原沒有完成。原本在資料庫位置的檔案已移開、沒有被更動，現在以「{kept}」這個名稱留在同一個資料夾。請不要刪除或移動這個資料夾裡名稱以資料庫檔名開頭的檔案；確認沒有其他程式在用這個資料庫後再還原一次。",
  done: "已還原：{projects} 個專案、{sessions} 筆 Session。還原前的資料已備份為「{safety}」。",
  doneNoSafety: "已還原：{projects} 個專案、{sessions} 筆 Session。",
  doneKept:
    "已還原：{projects} 個專案、{sessions} 筆 Session。原本的資料庫讀不出來，或旁邊有沒有完成的變更，所以沒有另外備份；它已原樣改名為「{kept}」，留在同一個資料夾。",
  doneKeptSideFiles:
    "已還原：{projects} 個專案、{sessions} 筆 Session。原本資料庫的位置沒有資料庫檔案，只有殘留的「-journal」等檔案；它們已原樣改名（例如「{kept}」），留在同一個資料夾。",
  pickTitle: "選擇備份檔",
  pickFilter: "資料庫備份",
  confirmTitle: "從備份還原",
  confirmMessage: "要用這份備份取代目前的資料嗎？",
  confirmDetail:
    "將被覆蓋的資料庫：\n{database}\n\n使用的備份：{time}，{size}\n\n還原前 App 會先自動備份目前的資料；讀不出來的資料庫不會備份，改成原樣改名保留在同一個資料夾。還原時服務會短暫重新啟動；如果還原在動到目前的資料庫之前失敗，它會留在原位；之後才失敗時，它會以新的檔名留在同一個資料夾，App 會告訴你那個檔名。\n\n還原前，請先關閉直接開啟此資料庫的外部程式，例如 sqlite3、資料庫瀏覽器或自訂腳本。",
  confirmDetailNoDatabase:
    "目前找不到資料庫檔案，不會有資料被覆蓋。\n\n使用的備份：{time}，{size}\n\n還原後服務會用這份備份啟動。",
  comparing: "正在比較這份備份和目前的資料…",
  comparisonOnlyCurrent: "只在目前資料庫的工作記錄：{n} 筆（還原後不會保留）",
  comparisonOnlyBackup: "只在備份的工作記錄：{n} 筆（還原後會回來）",
  comparisonStateChanged: "驗證或作廢狀態會改變的工作記錄：{n} 筆",
  comparisonScope:
    "以上包含所有專案，只比較工作記錄是否存在，以及驗證與作廢狀態。數字都是 0 時，正文與其他資料仍可能不同。",
  comparisonUnavailable: "明細無法確認：{reason}。仍可還原。",
  comparisonReasons: {
    "no-current": "目前沒有資料庫",
    "current-unreadable": "目前的資料庫讀不出來，或正被其他程式使用",
    "other-schema": "備份或目前的資料庫不是這一版的格式",
    "different-lineage": "這份備份來自另一個資料庫",
    timeout: "比較沒有完成",
  },
  comparisonUnchecked: "確認後的變動不會被檢查。",
  confirmButton: "還原",
  cancelButton: "取消",
  relocateTitle: "專案資料夾的位置",
  relocateMessage: "這份備份記錄了 {total} 個專案資料夾，其中 {missing} 個在這台電腦上找不到。",
  relocateDetail:
    "如果這是換電腦後的還原，請選擇專案現在存放的資料夾（它的上一層也可以），App 會把名稱相符的專案改到新位置。找不到的專案仍會還原，只是路徑維持舊的，之後仍可再還原一次來對應。",
  relocateDetailPartial: "已對應 {mapped} 個專案，還有 {missing} 個找不到。你可以再選一個資料夾，或照目前的對應還原。",
  relocateChoose: "選擇新位置…",
  relocateChooseAnother: "再選一個資料夾…",
  relocateSkip: "照原路徑還原",
  relocateFolderTitle: "選擇專案現在存放的資料夾",
  relocateNoMatch: "選的資料夾裡沒有名稱相符的專案。",
  confirmRemapLine: "{mapped} 個專案的路徑會改到你選的新位置。",
  doneRemapped: "{mapped} 個專案的路徑已改到新位置。",
  doneViolations: "備份裡原本就有 {count} 筆資料指向不存在的項目，已照原樣還原。",
  toLocal: TO_LOCAL_ZH,
  toLocalConfirmMessage: "要把這份備份還原成本機的新資料庫，並改用它嗎？",
  toLocalConfirmDetail:
    "使用的備份：{time}，{size}\n\nApp 會在預設的資料資料夾建立一個新的資料庫檔案，內容是這份備份，更新後改用它。目前的資料庫和這份備份都不會被改動或刪除；備份之後才寫入目前資料庫的資料，不會出現在新的資料庫裡。專案資料夾的路徑維持備份裡的記錄。",
  toLocalDone:
    "已還原成本機的新資料庫「{file}」並改用它：{projects} 個專案、{sessions} 筆 Session。先前的資料庫留在原來的位置，沒有變更。已經開著的 Agent 要重新開啟，才會改用新的資料庫。",
  toLocalKept:
    "這份備份含有目前版本讀不懂的時間，要先修正才能還原。目前的資料庫和這份備份都沒有變更；App 已把備份原樣複製到本機的「{copy}」，沒有更新。修正需要開發者工具：把環境變數 WORK_INTELLIGENCE_DB 設成這份副本，用 repair-instants 填入那些時間代表的正確時間，完成時會一併更新這份副本，再回到這裡按「選擇備份檔…」還原它。",
};

const en: RestoreMessages = {
  heading: "Restore from backup",
  intro:
    "Replace the current data with a backup. Before it does, the App makes an automatic backup of the current data; when the current database cannot be read (for example, an unfinished change is beside it), the App renames it, unchanged, in the same folder instead. If the restore does not succeed, the current database stays where it was; if it cannot be put back, the App tells you its new name. The service restarts briefly.",
  listHeading: "Available backups",
  loading: "Reading backups…",
  noBackups: "This database has no backups yet. You can also choose a backup file from another location.",
  noDatabase: "No database is set up yet, so there is nothing to restore into.",
  folderUnreadable: "The backup folder could not be read. You can still choose a backup file from another location.",
  listFailed: "The backup list could not be read. Try again in a moment.",
  chooseFile: "Choose a backup file…",
  refresh: "Refresh",
  restore: "Restore this backup…",
  restoring: "Restoring…",
  labels: {
    automatic: "Automatic backup",
    manual: "Manual backup",
    migration: "Backup before an upgrade",
    deletion: "Backup before a deletion",
    session_deletion: "Backup before a Session deletion",
    maintenance: "Backup before maintenance",
    import: "Backup before an import",
    picked: "File you chose",
  },
  factTime: "Backup time",
  factSize: "Size",
  factVersion: "Database version {version}",
  factContent: "{projects} projects, {sessions} sessions",
  unknownTime: "Unknown",
  problems: {
    "newer-schema":
      "This backup comes from a newer version of Work Intelligence that this version cannot use yet. Update the App first.",
    "not-database": "This is not a Work Intelligence database file.",
    corrupt: "This backup is damaged (it failed its integrity check) and cannot be restored.",
    unreadable: "This file could not be read. Check its access permissions.",
    missing: "This file was not found; it may have been moved or deleted.",
  },
  newerSchemaWithVersion:
    "This backup uses a newer database version ({version}) that this version of the App cannot use yet. Update the App, then restore.",
  agentsRunning:
    "Close Claude Code, Codex and other Agents before restoring. While they are open they may still be using the database, so the restore will not start.",
  pickCancelled: "Cancelled. Nothing was changed.",
  pickFailed: "This file could not be checked. Nothing was changed.",
  expired: "This backup choice has expired. Refresh the list and choose it again. Nothing was changed.",
  cancelled: "Cancelled. Nothing was changed.",
  busyRetry: "restore",
  busyOperation: "The App is busy with another operation. Wait for it to finish, then {retry}.",
  busyOperationNamed: "The App is busy: {what}. Wait for it to finish, then {retry}. Nothing was changed.",
  busyActivity:
    "The Dashboard is importing, backing up or exporting data. Wait for it to finish, then {retry}. Nothing was changed.",
  busyPageAction: "This window is running another action. Wait for it to finish, then {retry}. Nothing was changed.",
  busyUnknown:
    "The App could not confirm whether the Dashboard is working on data right now. Try again in a moment. Nothing was changed.",
  operations: {
    takeover: "starting the service",
    "change-port": "changing the port",
    "change-db": "changing the database",
    "apply-agent": "setting up an Agent",
    restart: "restarting the service",
    restore: "restoring a backup",
    maintenance: "maintaining the database",
    "legacy-disable": "disabling the old login service",
  },
  locked:
    "The database file could not be replaced: another program may be locking it (for example antivirus, cloud sync or a file-explorer preview), or the current user may not write it. The original database was not changed. Close those programs for a moment, make sure the database file and the lock file beside it can be written, and try again.",
  noSpace:
    "There is not enough disk space to restore. The original database was not changed. Free some space and try again.",
  verifyFailed:
    "The copy prepared for the restore failed its check after the upgrade, so the current database was not replaced. Use another backup.",
  sameFile: "This file is the database in use right now; there is nothing to restore.",
  migrationBlocked: `This backup is an older database, and restoring it updates it to the current version. A database cannot be updated where the current one is stored (for example a synced folder, a network or external drive, or a file with other hard links). You can press “${TO_LOCAL_EN}”: the App restores this backup to a new database on the local disk and switches to it.`,
  noDatabaseToRestore: "No database is set up yet, so nothing can be restored.",
  failed: "The restore did not succeed. The original database was not changed.",
  stopped: {
    DATABASE_SCHEMA_VERSION_TOO_NEW:
      "This backup comes from a newer version of Work Intelligence that this version cannot use yet. Update the App first.",
    DATABASE_SCHEMA_VERSION_INVALID: "The version record in this backup is invalid. Choose another backup.",
    DATABASE_MIGRATION_BACKUP_FAILED: "This backup could not be brought to the current version. Choose another backup.",
    DATABASE_MIGRATION_FAILED: "This backup could not be brought to the current version. Choose another backup.",
    DATABASE_UNREADABLE_TIMES:
      "This backup holds times that this version cannot read, and they have to be repaired before it can be restored. You can choose another backup. To use this one, copy the backup file to a local folder, set the environment variable WORK_INTELLIGENCE_DB to that copy, and use repair-instants to give the correct time for each of those values (this needs developer tools, and it updates the copy when it is done). Then come back here, press “Choose a backup file…” and restore that copy.",
    DATABASE_TEXT_ENCODING_UNSUPPORTED: "The text encoding of this backup is not supported. Choose another backup.",
    DATABASE_BUSY: "Another program is using the file. Try again in a moment.",
    DATABASE_READ_ONLY:
      "The temporary file the restore works on could not be written. Check the permissions of the folder.",
    DATABASE_DISK_FULL: "There is not enough disk space. Free some space and try again.",
    DATABASE_UPGRADE_REVOKED: "The restore was interrupted. Try again.",
    DATABASE_UPGRADE_UNCONFIRMED: "The restore was interrupted. Try again.",
    DATABASE_FILE_MISSING: "This backup file was not found; it may have been moved or deleted.",
    DATABASE_NEEDS_RECOVERY: "This backup has a change that was never finished. Choose another backup.",
    NODE_SQLITE_UNSUPPORTED: "The runtime of the program is too old. Install the App again.",
  },
  notRunning: "The service is not running. Open the Status tab and press Retry, or try the restore again.",
  dataIntact: "The original database was not changed.",
  previewChanged:
    "Your data or the backup file changed after the comparison, so nothing was restored. Choose the backup again and confirm.",
  outcomeUnknown:
    "The restore did not report a result, so it is not certain whether the database now holds the original data or the restored data. Before replacing anything the App makes an automatic backup of the current data; it should be in the backup folder (the newest backup in the list on this page). A database that cannot be read gets no such backup: it is renamed, unchanged, beside the database, with “.replaced-” in its name. Check that your data looks right, and restore a backup again if you need to.",
  startFailed:
    "The backup was restored, but the service could not start on the restored data. The data from before the restore was backed up as “{safety}” and is still in the backup folder. Check the Status tab, or restore another backup.",
  startFailedKept:
    "The backup was restored, but the service could not start on the restored data. The previous database could not be read, or had an unfinished change beside it, so no backup of it was made; it was renamed, unchanged, to “{kept}” in the same folder. Check the Status tab, or restore another backup.",
  startFailedKeptSideFiles:
    "The backup was restored, but the service could not start on the restored data. There was no database file at the database's location, only leftover files such as a “-journal”; they were renamed, unchanged, in the same folder (for example “{kept}”). Check the Status tab, or restore another backup.",
  failedKept:
    "The restore did not finish. The files at the database's location were moved aside unchanged and are now in the same folder as “{kept}”. Do not delete or move the files in that folder whose names start with the database's file name. Make sure no other program is using this database, then restore again.",
  done: "Restored: {projects} projects, {sessions} sessions. The data from before the restore was backed up as “{safety}”.",
  doneNoSafety: "Restored: {projects} projects, {sessions} sessions.",
  doneKept:
    "Restored: {projects} projects, {sessions} sessions. The previous database could not be read, or had an unfinished change beside it, so no backup of it was made; it was renamed, unchanged, to “{kept}” in the same folder.",
  doneKeptSideFiles:
    "Restored: {projects} projects, {sessions} sessions. There was no database file at the database's location, only leftover files such as a “-journal”; they were renamed, unchanged, in the same folder (for example “{kept}”).",
  pickTitle: "Choose a backup file",
  pickFilter: "Database backup",
  confirmTitle: "Restore from backup",
  confirmMessage: "Replace the current data with this backup?",
  confirmDetail:
    "Database that will be overwritten:\n{database}\n\nBackup used: {time}, {size}\n\nBefore restoring, the App makes an automatic backup of the current data; a database that cannot be read is not backed up but renamed, unchanged, in the same folder. The service restarts briefly; if the restore fails before it touches the current database, that database stays where it was; if it fails later, the database stays in the same folder under a new name, which the App tells you.\n\nBefore restoring, close any other program that opens this database directly, such as sqlite3, a database browser or your own scripts.",
  confirmDetailNoDatabase:
    "No database file was found, so no data will be overwritten.\n\nBackup used: {time}, {size}\n\nAfter the restore the service starts on this backup.",
  comparing: "Comparing this backup with your current data…",
  comparisonOnlyCurrent: "Work records only in the current database: {n} (not kept after restoring)",
  comparisonOnlyBackup: "Work records only in the backup: {n} (they come back)",
  comparisonStateChanged: "Work records whose verification or void state changes: {n}",
  comparisonScope:
    "This covers every project and compares only whether a record exists and its verification and void state. Even if all three are 0, texts and other data may differ.",
  comparisonUnavailable: "Details could not be confirmed: {reason}. You can still restore.",
  comparisonReasons: {
    "no-current": "there is no current database",
    "current-unreadable": "the current database cannot be read, or another program is using it",
    "other-schema": "the backup or the current database is not in this version's format",
    "different-lineage": "this backup comes from a different database",
    timeout: "the comparison did not finish",
  },
  comparisonUnchecked: "Changes made after you confirm will not be detected.",
  confirmButton: "Restore",
  cancelButton: "Cancel",
  relocateTitle: "Project folder locations",
  relocateMessage: "This backup records {total} project folders; {missing} of them are not on this computer.",
  relocateDetail:
    "If you are restoring on a new computer, choose the folder where your projects are now (their parent folder works too) and the App points the projects with matching names at the new place. Projects it cannot find are still restored; they keep their old path, and a later restore can map them.",
  relocateDetailPartial:
    "{mapped} projects are matched; {missing} are still not found. Choose another folder, or restore with the matches so far.",
  relocateChoose: "Choose the new location…",
  relocateChooseAnother: "Choose another folder…",
  relocateSkip: "Restore with the old paths",
  relocateFolderTitle: "Choose the folder where your projects are now",
  relocateNoMatch: "The folder you chose has no project with a matching name.",
  confirmRemapLine: "{mapped} projects will point at the new place you chose.",
  doneRemapped: "{mapped} projects now point at the new place.",
  doneViolations:
    "The backup already had {count} row(s) pointing to an item that does not exist; they were restored as they were.",
  toLocal: TO_LOCAL_EN,
  toLocalConfirmMessage: "Restore this backup to a new local database and switch to it?",
  toLocalConfirmDetail:
    "Backup used: {time}, {size}\n\nThe App makes a new database file from this backup in its default data folder, updates it and switches to it. The current database and this backup are not changed or deleted; data written to the current database after this backup will not be in the new one. Project folders keep the paths the backup records.",
  toLocalDone:
    "Restored to the new local database “{file}”, which the App now uses: {projects} projects, {sessions} sessions. The previous database stays where it was, unchanged. Agents that are already open use the new database once they are reopened.",
  toLocalKept:
    "This backup holds times that this version cannot read, and they have to be repaired before it can be restored. The current database and this backup were not changed. The App copied the backup to the local disk as it is, “{copy}”, without updating it. The repair needs developer tools: set the environment variable WORK_INTELLIGENCE_DB to that copy and use repair-instants to give the correct time for each of those values; it updates the copy when it is done. Then come back here, press “Choose a backup file…” and restore it.",
};

export function restoreMessages(locale: ShellLocale): RestoreMessages {
  return locale === "zh-TW" ? zhTW : en;
}

export function formatBackupSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value >= 100 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

export function busyText(
  messages: RestoreMessages,
  busy: RestoreBusyDetail | undefined,
  retry: string = messages.busyRetry,
): string {
  switch (busy?.source) {
    case "operation":
      return formatMessage(messages.busyOperationNamed, { what: messages.operations[busy.operation], retry });
    case "activity":
      return formatMessage(messages.busyActivity, { retry });
    case "page-action":
      return formatMessage(messages.busyPageAction, { retry });
    case "unknown":
      return messages.busyUnknown;
    default:
      return formatMessage(messages.busyOperation, { retry });
  }
}

/** The lines the confirmation shows about what would be replaced. */
export function comparisonText(messages: RestoreMessages, comparison: RestoreComparison): string {
  const lines =
    comparison.kind === "not-compared"
      ? [formatMessage(messages.comparisonUnavailable, { reason: messages.comparisonReasons[comparison.reason] })]
      : [
          formatMessage(messages.comparisonOnlyCurrent, { n: String(comparison.onlyCurrent) }),
          formatMessage(messages.comparisonOnlyBackup, { n: String(comparison.onlyBackup) }),
          formatMessage(messages.comparisonStateChanged, { n: String(comparison.stateChanged) }),
          messages.comparisonScope,
        ];
  if (comparison.currentUnchecked) lines.push(messages.comparisonUnchecked);
  return lines.join("\n");
}

export function pickFailureText(messages: RestoreMessages, result: Extract<RestorePickResult, { ok: false }>): string {
  if (result.reason === "newer-schema" && result.schemaVersion !== undefined) {
    return formatMessage(messages.newerSchemaWithVersion, { version: String(result.schemaVersion) });
  }
  switch (result.reason) {
    case "cancelled":
      return messages.pickCancelled;
    case "invalid":
    case "failed":
      return messages.pickFailed;
    default:
      return messages.problems[result.reason];
  }
}

/** A storage stop code is its own reason, worded by the `stopped` table of the entry that met it. */
export function isStop(
  messages: { readonly stopped: Readonly<Record<DatabaseInitializationErrorCode, string>> },
  reason: string,
): reason is DatabaseInitializationErrorCode {
  return Object.hasOwn(messages.stopped, reason);
}

export function runFailureText(messages: RestoreMessages, result: Extract<RestoreRunResult, { ok: false }>): string {
  const tail = result.backendRunning ? "" : ` ${messages.notRunning}`;
  if (result.previousKeptAs && result.reason !== "start-failed") {
    return `${formatMessage(messages.failedKept, { kept: result.previousKeptAs })}${tail}`;
  }
  if (isStop(messages, result.reason)) return `${messages.stopped[result.reason]} ${messages.dataIntact}${tail}`;
  switch (result.reason) {
    case "expired":
      return messages.expired;
    case "cancelled":
      return messages.cancelled;
    case "busy":
      return busyText(messages, result.busy);
    case "agents-running":
      return `${messages.agentsRunning} ${messages.dataIntact}${tail}`;
    case "locked":
      return `${messages.locked}${tail}`;
    case "no-space":
      return `${messages.noSpace}${tail}`;
    case "verify-failed":
      return `${messages.verifyFailed}${tail}`;
    case "same-file":
      return messages.sameFile;
    case "preview-changed":
      return `${messages.previewChanged} ${messages.dataIntact}${tail}`;
    case "migration-blocked-by-storage":
      return `${messages.migrationBlocked} ${messages.dataIntact}${tail}`;
    case "no-database":
      return messages.noDatabaseToRestore;
    case "newer-schema":
    case "not-database":
    case "corrupt":
    case "missing":
      return `${messages.problems[result.reason]} ${messages.dataIntact}${tail}`;
    case "outcome-unknown":
      return `${messages.outcomeUnknown}${tail}`;
    case "start-failed":
      return result.previousKeptAs
        ? formatMessage(
            isSideFileName(result.previousKeptAs) ? messages.startFailedKeptSideFiles : messages.startFailedKept,
            { kept: result.previousKeptAs },
          )
        : formatMessage(messages.startFailed, { safety: result.safetyBackup ?? "" });
    case "failed":
    case "invalid":
      return `${messages.failed}${tail}`;
  }
}

export function runSuccessText(messages: RestoreMessages, result: Extract<RestoreRunResult, { ok: true }>): string {
  const values = {
    projects: String(result.projects),
    sessions: String(result.sessions),
    safety: result.safetyBackup ?? "",
    kept: result.previousKeptAs ?? "",
  };
  const template = result.previousKeptAs
    ? isSideFileName(result.previousKeptAs)
      ? messages.doneKeptSideFiles
      : messages.doneKept
    : result.safetyBackup
      ? messages.done
      : messages.doneNoSafety;
  const base = formatMessage(template, values);
  const moved = result.remapped
    ? `${base} ${formatMessage(messages.doneRemapped, { mapped: String(result.remapped) })}`
    : base;
  return withRestoredViolations(messages, moved, result.foreignKeyViolations);
}

/** `message`, followed by what the restored data already broke when it did (#665). */
export function withRestoredViolations(messages: RestoreMessages, message: string, violations?: number): string {
  return violations ? `${message} ${formatMessage(messages.doneViolations, { count: String(violations) })}` : message;
}
