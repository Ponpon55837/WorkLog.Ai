import type { ProjectDataExcess } from "@work-intelligence/core";
import { commandName } from "@work-intelligence/shared";
import { STANDALONE } from "@work-intelligence/shared/database-location";
import type { LanguageText } from "@work-intelligence/shared/language-error";
import type { DisplayLanguage } from "../../../scripts/entry/display-language.mjs";

type TextTable = Record<string, Record<DisplayLanguage, (...facts: never[]) => string>>;

/** A stop that says the same whatever it met. */
export const DATABASE_STOP = {
  unfinishedChange: {
    "zh-TW":
      "資料庫旁有一筆沒有完成的變更（檔名結尾是「-journal」的檔案），無法確認它屬於這個資料庫，所以 Work Intelligence 沒有以寫入方式開啟它，也沒有寫入任何東西。請開啟桌面 App，依「狀態」分頁「資料庫」卡片的說明按「撤銷沒有完成的變更」或「從備份還原」；還原時目前的檔案會原樣改名保留。",
    "en-US":
      'There is an unfinished change beside the database (a file whose name ends in "-journal"). It could not be confirmed that it belongs to this database, so Work Intelligence did not open the database for writing and wrote nothing. Open the desktop App and follow the Database card on the Status tab: choose "Undo the unfinished change" or "Restore from backup". A restore keeps the current files as they are, under new names.',
  },
  leftoverFiles: {
    "zh-TW":
      "資料庫的位置沒有資料庫檔案，旁邊卻留著它的「-journal」等檔案，或還原時改名保留的檔案（名稱含「.replaced-」），或舊版還原留下的暫存檔（名稱含「.restoring」）。在這裡建立新的資料庫會讓 SQLite 刪除或套用那些檔案，或占住還原要放回的位置，所以 Work Intelligence 沒有建立。要找回資料時，請開啟桌面 App 按「從備份還原」（殘留的檔案會原樣改名保留）；確定不需要那些檔案、要從空的資料庫重新開始時，可以自己把它們移到別的資料夾（Agent 不會替你移動）。",
    "en-US":
      'There is no database file at the database\'s location, but files of it are still beside it: a "-journal" or similar file, files a restore kept under another name (with ".replaced-" in it), or temporary files of a restore by an earlier version (with ".restoring" in it). A new database here would make SQLite delete or apply those files, or take the place a restore has to fill, so Work Intelligence did not create one. To get the data back, open the desktop App and choose "Restore from backup" (the leftover files are kept as they are, under new names). If you are sure you do not need those files and want to start from an empty database, move them to another folder yourself (an Agent will not move them for you).',
  },
  backupDiskFull: {
    "zh-TW":
      "磁碟空間不足，寫不下更新前的備份；Work Intelligence 尚未修改資料庫。請釋放備份資料夾所在磁碟的空間後再試。",
    "en-US":
      "There is not enough disk space for the backup made before the update. Work Intelligence has not changed the database. Free up space on the disk that holds the backup folder, then try again.",
  },
  migrationBackupFailed: {
    "zh-TW": "migration 前自動備份失敗；為保護資料，Work Intelligence 已停止開啟這個資料庫。請檢查備份目錄後再試。",
    "en-US":
      "The automatic backup before the migration failed. To protect your data, Work Intelligence did not open this database. Check the backup folder, then try again.",
  },
  schemaVersionInvalid: {
    "zh-TW": "資料庫的 schema 版本資訊無效；Work Intelligence 尚未修改資料庫。請更新 Work Intelligence 或從備份還原。",
    "en-US":
      "The database's schema version information is not valid. Work Intelligence has not changed the database. Update Work Intelligence or restore from a backup.",
  },
  upgradeRevoked: {
    "zh-TW": "這次資料庫更新已由 App 的啟動復原撤回；Work Intelligence 沒有修改資料庫。",
    "en-US":
      "The App's start-up recovery withdrew this database update. Work Intelligence did not change the database.",
  },
  upgradeUnconfirmed: {
    "zh-TW":
      "讀不到 App 的操作紀錄，無法確認這次資料庫更新仍然有效；Work Intelligence 沒有修改資料庫。請再試一次更新。",
    "en-US":
      "The App's operation log could not be read, so it is not certain that this database update still stands. Work Intelligence did not change the database. Try the update again.",
  },
  fileMissing: {
    "zh-TW": "找不到先前確認的資料庫檔案；Work Intelligence 不會建立新的資料庫。",
    "en-US": "The database file confirmed earlier was not found. Work Intelligence does not create a new database.",
  },
  schemaChanged: {
    "zh-TW": "資料庫 schema 已更新，請重新啟動 Work Intelligence。",
    "en-US": "The database schema was updated. Restart Work Intelligence.",
  },
  restoredCopyUnhealthy: {
    "zh-TW": "還原用的資料庫副本在升級後未通過完整性檢查；目前的資料庫沒有被取代。請改用其他備份檔。",
    "en-US":
      "The copy to restore did not pass the integrity check after its upgrade. The current database was not replaced. Use another backup file.",
  },
} satisfies Record<string, LanguageText>;

/** The same for a command run on the database: maintenance, cleanup, repair, rebuild. The bundled MCP server runs none and leaves these out. */
export const COMMAND_STOP = {
  inUse: {
    "zh-TW": "資料庫目前無法取得獨佔鎖。請先停止 Work Intelligence server，並關閉會啟動 MCP 的 Agent 對話後重試。",
    "en-US":
      "The database could not be locked for exclusive use. Stop the Work Intelligence server and close the Agent conversations that start MCP, then try again.",
  },
  integrityFailed: {
    "zh-TW": "資料庫完整性檢查失敗；已停止維護，請先從備份還原或尋求協助。",
    "en-US":
      "The database did not pass its integrity check. Maintenance was stopped; restore from a backup or ask for help first.",
  },
  maintainUnreadable: {
    "zh-TW": "無法讀取這個檔案；它不是 Work Intelligence 資料庫或已損壞。維護程序沒有變更檔案。",
    "en-US":
      "This file could not be read: it is not a Work Intelligence database, or it is damaged. Maintenance did not change it.",
  },
  maintainNotOpened: {
    "zh-TW": "無法開啟資料庫；檢查檔案權限後再試。",
    "en-US": "The database could not be opened. Check the file's permissions, then try again.",
  },
  maintainOtherFile: {
    "zh-TW": "指定檔案不是 Work Intelligence 資料庫；維護程序沒有變更檔案。",
    "en-US": "The file is not a Work Intelligence database. Maintenance did not change it.",
  },
  maintainNeedsMigration: {
    "zh-TW": "資料庫需要先更新；維護程序沒有變更檔案。",
    "en-US": "The database has to be updated first. Maintenance did not change it.",
  },
  maintainBackupFailed: {
    "zh-TW": "維護前備份失敗；資料庫沒有進入維護程序。請檢查備份目錄後重試。",
    "en-US":
      "The backup before maintenance failed, so maintenance did not start. Check the backup folder, then try again.",
  },
  repairMissing: {
    "zh-TW": "找不到已建立的資料庫。",
    "en-US": "No database was found.",
  },
  repairOtherFile: {
    "zh-TW": "指定檔案不是 Work Intelligence 資料庫；沒有變更檔案。",
    "en-US": "The file is not a Work Intelligence database. It was not changed.",
  },
  redactMissing: {
    "zh-TW": "找不到已建立的資料庫；敏感資料整理沒有執行。",
    "en-US": "No database was found. The cleanup of sensitive data did not run.",
  },
  redactUnreadable: {
    "zh-TW": "無法讀取這個檔案；它不是 Work Intelligence 資料庫或已損壞。敏感資料整理沒有執行。",
    "en-US":
      "This file could not be read: it is not a Work Intelligence database, or it is damaged. The cleanup of sensitive data did not run.",
  },
  redactNotOpened: {
    "zh-TW": "無法開啟資料庫；敏感資料整理沒有執行。",
    "en-US": "The database could not be opened. The cleanup of sensitive data did not run.",
  },
  redactOtherFile: {
    "zh-TW": "指定檔案不是 Work Intelligence 資料庫。",
    "en-US": "The file is not a Work Intelligence database.",
  },
  redactBackupFailed: {
    "zh-TW": "整理前備份失敗；資料庫沒有變更。",
    "en-US": "The backup before the cleanup failed. The database was not changed.",
  },
  redactFailed: {
    "zh-TW": "資料庫敏感資料整理失敗；變更已回復。",
    "en-US": "The cleanup of sensitive data failed. Its changes were undone.",
  },
  scopeBeforeInvalid: {
    "zh-TW": "--before 需要一個 ISO 8601 時間。",
    "en-US": "--before needs an ISO 8601 time.",
  },
  scopeMissing: {
    "zh-TW": "私密區塊整理需要範圍：--all、--project、--session、--before 或 --field 至少一項。",
    "en-US":
      "The cleanup of private blocks needs a scope: at least one of --all, --project, --session, --before or --field.",
  },
  scopeAllAlone: {
    "zh-TW": "--all 不可和其他範圍一起使用。",
    "en-US": "--all cannot be used with another scope.",
  },
  projectionsMissing: {
    "zh-TW": "找不到已建立的資料庫；沒有重建任何投影。",
    "en-US": "No database was found. No projection was rebuilt.",
  },
  projectionsNeedMigration: {
    "zh-TW": "資料庫需要先更新到本版（啟動一次 Work Intelligence 即可）；沒有重建任何投影。",
    "en-US":
      "The database has to be updated to this version first (starting Work Intelligence once does it). No projection was rebuilt.",
  },
  projectionsBusy: {
    "zh-TW": "資料庫持續忙碌；重建沒有完成，請稍後再執行一次。",
    "en-US": "The database stayed busy, so the rebuild was not completed. Run it again later.",
  },
} satisfies Record<string, LanguageText>;

/** The rows of one table whose parent is gone; `first`: the id of one of them, when it has one. */
interface MissingParents {
  table: string;
  rows: number;
  first: string | undefined;
}

/** One row a cleanup would make too large; the sizes are written out already. */
export interface TooLargeRow {
  /** The Session the row belongs to, else "". */
  session: string;
  id: string;
  /** With its table; the table alone when the whole row is too large. */
  column: string;
  size: string;
  limit: ProjectDataExcess["limit"];
  max: string;
}

/** The sentences that name what a stop met. Sizes are written in GiB already. */
export const DATABASE_STOP_WITH = {
  recovery: {
    "zh-TW": (database: string, newestBackup: string | undefined) =>
      [
        "停下的資料庫：",
        database,
        ...(newestBackup ? ["最新的更新前備份：", newestBackup] : []),
        `沒有桌面 App 時，關閉開著 Work Intelligence MCP 的 Agent 對話，${STANDALONE ? "" : "在 Work Intelligence checkout 的根目錄"}執行 ${commandName("db:restore")}，後面接要還原的備份檔路徑。db:restore 沒有選擇資料庫的選項，它還原的是環境變數 WORK_INTELLIGENCE_DB 指向的資料庫，沒有設定時是預設位置的資料庫，不一定是這一個；所以執行前要把 WORK_INTELLIGENCE_DB 設成上面「停下的資料庫」的完整路徑。${commandName("db:backups")} 在同樣的設定下列出其他備份。`,
      ].join("\n"),
    "en-US": (database: string, newestBackup: string | undefined) =>
      [
        "The database that was stopped:",
        database,
        ...(newestBackup ? ["The newest pre-update backup:", newestBackup] : []),
        `Without the desktop App, close the Agent conversations that have the Work Intelligence MCP open and run ${commandName("db:restore")}${STANDALONE ? "" : " in the root folder of the Work Intelligence checkout"}, followed by the path of the backup file to restore. db:restore has no option to choose the database: it restores the one the environment variable WORK_INTELLIGENCE_DB names, or the one at the default location when it is not set, which may not be this one. So set WORK_INTELLIGENCE_DB to the full path of the stopped database above before you run it. With the same setting, ${commandName("db:backups")} lists the other backups.`,
      ].join("\n"),
  },
  schemaVersionTooNew: {
    "zh-TW": (found: number, supported: number) =>
      `資料庫 schema 版本 ${found} 比此程式支援的版本 ${supported} 新。請更新 Work Intelligence 後再開啟資料庫。`,
    "en-US": (found: number, supported: number) =>
      `The database's schema version ${found} is newer than version ${supported}, the newest this program supports. Update Work Intelligence before you open the database.`,
  },
  switchFailed: {
    "zh-TW": ({ migrated, backupKept, diskFull }: { migrated: boolean; backupKept: boolean; diskFull: boolean }) =>
      `${migrated ? "資料庫已更新到新版本" : "資料庫已是新版本，不需要更新"}${backupKept ? "，更新前的備份已保留" : ""}。${
        migrated ? "更新完成後" : ""
      }切換到 WAL 寫入模式時${
        diskFull
          ? "磁碟空間不足，所以還沒有切換。請釋放資料庫所在磁碟的空間後再開啟，Work Intelligence 會接著切換。"
          : "失敗，所以還沒有切換。請再開啟一次；仍然失敗時，請從備份還原或更新 Work Intelligence。"
      }`,
    "en-US": ({ migrated, backupKept, diskFull }: { migrated: boolean; backupKept: boolean; diskFull: boolean }) =>
      `${migrated ? "The database was updated to the new version" : "The database is already at the new version and needs no update"}${
        backupKept ? ", and the pre-update backup was kept" : ""
      }. ${migrated ? "After the update, the" : "The"} switch to WAL write mode ${
        diskFull
          ? "did not happen because the disk is full. Free up space on the disk that holds the database and open it again; Work Intelligence then makes the switch."
          : "failed, so it has not been made yet. Open the database again; if it still fails, restore from a backup or update Work Intelligence."
      }`,
  },
  missingParents: {
    "zh-TW": (groups: readonly MissingParents[]) =>
      groups.map(({ table, rows, first }) => `${table} ${rows} 筆（第一筆 ID ${first ?? "無法取得"}）`).join("、"),
    "en-US": (groups: readonly MissingParents[]) =>
      groups
        .map(
          ({ table, rows, first }) =>
            `${table}: ${rows} ${rows === 1 ? "row" : "rows"} (first ID ${first ?? "not available"})`,
        )
        .join(", "),
  },
} satisfies TextTable;

/** The commands' sentences that name what a stop met. */
export const COMMAND_STOP_WITH = {
  maintainMissing: {
    "zh-TW": () => `找不到已建立的資料庫；請先執行 ${commandName("start")} 建立資料庫，再執行維護。`,
    "en-US": () => `No database was found. Run ${commandName("start")} to create one before you run maintenance.`,
  },
  maintainFailedAfterBackup: {
    "zh-TW": () => `資料庫維護未完成；維護前備份已保留，請執行 ${commandName("check")} 檢查結果。`,
    "en-US": () =>
      `Database maintenance was not completed. The backup made before it was kept; run ${commandName("check")} to check the result.`,
  },
  maintainFailed: {
    "zh-TW": () => `資料庫維護未完成；若已建立維護前備份，請保留該檔案並執行 ${commandName("check")} 檢查結果。`,
    "en-US": () =>
      `Database maintenance was not completed. If a backup was made before it, keep that file and run ${commandName("check")} to check the result.`,
  },
  readingNotListed: {
    "zh-TW": (read: string) => `${read} 不在升級停下時列出的文字中；沒有變更檔案。`,
    "en-US": (read: string) =>
      `${read} is not one of the texts listed when the upgrade stopped. The file was not changed.`,
  },
  readingInvalid: {
    "zh-TW": (as: string) =>
      `${as} 不是 UTC 西元 0000–9999 年內、帶時差的 ISO 8601 時間（例如 2026-01-31T09:30:00+08:00）；沒有變更檔案。`,
    "en-US": (as: string) =>
      `${as} is not an ISO 8601 time with an offset, within the UTC years 0000–9999 (for example 2026-01-31T09:30:00+08:00). The file was not changed.`,
  },
  readingConflict: {
    "zh-TW": (read: string, earlier: string, later: string) =>
      `${read} 被指定了兩個不同的時間（${earlier}、${later}）；每段原文只能有一個時間。沒有變更檔案。`,
    "en-US": (read: string, earlier: string, later: string) =>
      `${read} was given two different times (${earlier}, ${later}); each text can have only one. The file was not changed.`,
  },
  scopeFieldsUnknown: {
    "zh-TW": (fields: readonly string[]) => `不是可整理的欄位：${fields.join("、")}。`,
    "en-US": (fields: readonly string[]) => `Not a field that can be cleaned up: ${fields.join(", ")}.`,
  },
  tooLargeRow: {
    "zh-TW": ({ session, id, column, size, limit, max }: TooLargeRow) =>
      `- ${session ? `工作記錄 ${session}` : `記錄 ${id}`}，${column}：${size} ${{ length: "字元", depth: "層巢狀", bytes: "位元組" }[limit]}（上限 ${max}）`,
    "en-US": ({ session, id, column, size, limit, max }: TooLargeRow) =>
      `- ${session ? `Session ${session}` : `Record ${id}`}, ${column}: ${size} ${{ length: "characters", depth: "nested levels", bytes: "bytes" }[limit]} (limit ${max})`,
  },
  tooLarge: {
    "zh-TW": (total: number, lines: readonly string[]) =>
      `私密區塊整理沒有執行，資料庫沒有變更：有 ${total} 筆記錄換成標記後會超過匯入能接受的上限。\n${lines.join("\n")}${
        total > lines.length ? `\n- 另有 ${total - lines.length} 筆` : ""
      }\n請先刪除列出的記錄（工作記錄要先作廢再永久刪除），能編輯的也可以先縮短，再執行一次。`,
    "en-US": (total: number, lines: readonly string[]) =>
      `The cleanup of private blocks did not run and the database was not changed: with markers in place of the blocks, ${total} ${
        total === 1 ? "record" : "records"
      } would go over what an import accepts.\n${lines.join("\n")}${
        total > lines.length ? `\n- ${total - lines.length} more` : ""
      }\nDelete the listed records first (void a Session before you delete it permanently), or shorten the ones you can edit, then run it again.`,
  },
  projectionUnknown: {
    "zh-TW": (name: string, known: readonly string[]) =>
      `沒有名為「${name}」的投影；可用的有：${known.join("、") || "（無）"}。`,
    "en-US": (name: string, known: readonly string[]) =>
      `There is no projection named "${name}". Available: ${known.join(", ") || "none"}.`,
  },
} satisfies TextTable;
