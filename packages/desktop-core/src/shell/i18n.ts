import type { UpgradeStop } from "@work-intelligence/schema";
import type { BackendErrorCode } from "../backend/errors.js";
import type { SettleVerdict } from "../db-source/storage-policy.js";
import type { OperationKind, RecoveryNoticeKind } from "../operations/journal-record.js";
import type { AppTab } from "./app-tabs.js";
import type { ShellFailure } from "./recent-errors.js";
import type { RepairBusyReason, RepairBusyWhat } from "./repair-busy.js";

export type ShellLocale = "zh-TW" | "en";

export type ShellErrorCode =
  | "RUNTIME_INSTALL_FAILED"
  | "RUNTIME_IN_USE"
  | "RUNTIME_UNSAFE_PERMISSIONS"
  | "RUNTIME_ACL_UNREADABLE"
  | "LEGACY_SERVICE_ACTIVE"
  | "DB_INTEGRITY_CHECK_FAILED"
  | "DB_STORAGE_NETWORK"
  | "DIAGNOSTICS_SCAN_FAILED"
  | "SETTINGS_NOT_WRITTEN";

export interface ErrorMessage {
  readonly title: string;
  readonly hint: string;
}

/**
 * What the App offers after a failure: `update` is the "Back up and update database" button, `retry` points at "Retry
 * start" (the file is not shown to be as before, so it is never updated again from here), `none` adds no step.
 */
export type FailureOffer = "update" | "retry" | "none";

export interface FailureMessage extends ErrorMessage {
  readonly offer: FailureOffer;
}

/** The stops whose title names what became of the database. */
type TitledUpgradeStop = "SCHEMA_MIGRATION_BLOCKED" | "DB_DISK_FULL" | "DB_BUSY";
/** Codes that are an upgrade stop only when they carry its facts; with facts their reason is `reasons[code]`. */
type FactsOnlyUpgradeStop = "DB_BUSY";
type DatabaseTitles = Readonly<Record<UpgradeStop["database"], string>>;

/** Sentences of an upgrade stop's hint, one per fact storage reported (`UpgradeStop`). */
export interface UpgradeStopMessages {
  readonly titles: Readonly<Record<TitledUpgradeStop, DatabaseTitles>>;
  readonly reasons: Readonly<Record<FactsOnlyUpgradeStop, string>>;
  readonly database: Readonly<Record<UpgradeStop["database"], string>>;
  readonly backup: Readonly<Record<UpgradeStop["backup"], string>>;
  /** `copy` replaces `update` where the database cannot be updated in place (`UpdateButton`). */
  readonly offers: Readonly<Record<Exclude<FailureOffer, "none"> | "copy", string>>;
  readonly separator: string;
}

export interface ShellMessages {
  readonly appName: string;
  readonly trayOpenDashboard: string;
  readonly trayOpenApp: string;
  readonly trayQuit: string;
  readonly trayDisabledTemplate: string;
  readonly trayReasonStarting: string;
  readonly trayWaitingForDatabaseWriter: string;
  readonly trayReasonNeedsRepair: string;
  readonly trayReasonStopped: string;
  readonly trayTooltipManaged: string;
  readonly trayTooltipNeedsRepair: string;
  readonly trayBackgroundHint: string;
  readonly trayLocationMac: string;
  readonly trayLocationWindows: string;
  readonly trayLocationOther: string;
  readonly tabLabels: Readonly<Record<AppTab, string>>;
  readonly tabListLabel: string;
  readonly tabAttentionLabel: string;
  readonly tabBusyLabel: string;
  readonly moreActions: string;
  readonly statusOpenData: string;
  readonly recoveryHeading: string;
  readonly recoveryNotices: Readonly<Record<RecoveryNoticeKind, string>>;
  readonly recoveryNextSteps: Readonly<Record<RecoveryNoticeKind, string>>;
  readonly recoveryOperationNames: Readonly<Record<OperationKind, string>>;
  readonly recoveryOpenTab: string;
  readonly recoveryDismiss: string;
  readonly menuAbout: string;
  readonly menuEdit: string;
  readonly menuWindow: string;
  readonly menuCloseWindow: string;
  readonly quitTitle: string;
  readonly quitMessage: string;
  readonly quitLastBackup: string;
  readonly quitNoBackup: string;
  readonly quitUnknownBackup: string;
  readonly quitConfirm: string;
  readonly quitCancel: string;
  readonly notifyTitle: string;
  readonly startupFailedTitle: string;
  readonly startupFailedMessage: string;
  readonly journalNewerVersion: string;
  readonly notifyBody: string;
  readonly repairIntro: string;
  readonly repairServiceHeading: string;
  readonly repairDatabaseHeading: string;
  readonly repairErrorsHeading: string;
  readonly repairNoErrors: string;
  readonly repairNoDatabase: string;
  readonly repairCandidates: string;
  readonly repairConfirmCandidate: string;
  readonly repairBusy: string;
  readonly repairBusyOperation: string;
  readonly repairBusyWhat: Readonly<Record<RepairBusyWhat, string>>;
  readonly repairBusyNamed: string;
  readonly repairBusyActivity: string;
  readonly repairBusyUnknown: string;
  readonly repairConfirmMigrate: string;
  readonly repairMigrationNote: string;
  readonly repairOwnMigrationNote: string;
  readonly repairOwnMigrationCopyNote: string;
  readonly actionApproveMigration: string;
  readonly actionCopyAndMigrate: string;
  readonly actionUndoUnfinishedChange: string;
  readonly actionUndoAndCheck: string;
  readonly unfinishedChangeUndone: string;
  /** The database card's words on `needs-recovery`, by `settleVerdict` (#677); a button only with `allowed`. */
  readonly unfinishedChange: Readonly<Record<SettleVerdict, string>>;
  /** The same for a found or chosen database, which 「從備份還原」 does not replace. */
  readonly candidateUnfinishedChange: Readonly<Record<SettleVerdict, string>>;
  readonly migrationWorking: string;
  readonly migrationDone: string;
  readonly repairCandidateNotUsable: string;
  readonly quitStopIncompleteTitle: string;
  readonly quitStopIncompleteMessage: string;
  readonly quitStopIncompleteOk: string;
  readonly repairDone: string;
  readonly databaseChangedDone: string;
  readonly repairRecovered: string;
  readonly repairRecoveredHint: string;
  readonly repairProjectCount: string;
  readonly repairProjectCountLabel: string;
  readonly notifyRecoveredTitle: string;
  readonly notifyRecoveredBody: string;
  readonly repairFailedGeneric: string;
  readonly actionRetry: string;
  readonly actionChooseDatabase: string;
  readonly actionOpenDatabaseFolder: string;
  readonly actionOpenBackups: string;
  readonly actionOpenLogs: string;
  readonly actionExport: string;
  readonly agentsTooLargeNote: string;
  readonly agentsAckUndiffable: string;
  readonly legacyActiveNoOverrideHint: string;
  readonly ownerLabel: string;
  readonly backendLabel: string;
  readonly databaseStatusLabel: string;
  readonly lastBackupLabel: string;
  readonly owners: Readonly<Record<string, string>>;
  readonly backends: Readonly<Record<string, string>>;
  readonly databaseStatuses: Readonly<Record<string, string>>;
  readonly errors: Readonly<Record<BackendErrorCode | ShellErrorCode, ErrorMessage>>;
  readonly upgradeStop: UpgradeStopMessages;
}

interface UpgradeStopRow {
  /** Before the database fact: a file not shown unchanged turns `update` into `retry`. */
  readonly offer: "update" | "none";
  /**
   * The code also names a failure that is no upgrade stop (`DB_BUSY`: a plain read that met a lock for a moment), so it
   * is one only when it carries facts; without them its fixed text stands.
   */
  readonly factsOnly?: true;
}

/**
 * Which update button the App shows for the database in use: `approve` (「先備份再更新資料庫」), `copy` (「複製到本機
 * 資料夾後更新」, where the storage forbids an update in place) or none. The `update` offer names the one shown.
 */
export type UpdateButton = "approve" | "copy" | null;

/**
 * The one table of the failures that stopped a database upgrade (or the open before it): it decides, with the facts the
 * failure carries, the title, the hint and whether the App offers the update. A failure without facts is read as
 * `unconfirmed`, which claims nothing about the file. The fixed text of these codes (`errors[code]`) says why the update
 * stopped and never what state the database is in: only the database sentence chosen by the facts says that.
 */
const UPGRADE_STOPS: Readonly<Partial<Record<BackendErrorCode | ShellErrorCode, UpgradeStopRow>>> = {
  SCHEMA_UPDATE_NOT_APPROVED: { offer: "update" },
  SCHEMA_MIGRATION_BACKUP_FAILED: { offer: "update" },
  SCHEMA_MIGRATION_BLOCKED: { offer: "update" },
  SCHEMA_UPGRADE_REVOKED: { offer: "update" },
  SCHEMA_UPGRADE_UNCONFIRMED: { offer: "update" },
  SCHEMA_TIMES_UNREADABLE: { offer: "none" },
  SCHEMA_TEXT_ENCODING_UNSUPPORTED: { offer: "none" },
  DB_DISK_FULL: { offer: "update" },
  // The upgrade waited for another program's lock and did not get it (storage `DATABASE_BUSY`, with facts).
  DB_BUSY: { offer: "update", factsOnly: true },
};

const zhTW: ShellMessages = {
  appName: "Work Intelligence",
  trayOpenDashboard: "開啟 Dashboard",
  trayOpenApp: "開啟 {name}…",
  trayQuit: "退出（退出後不會每日備份）",
  trayDisabledTemplate: "{label}（{reason}）",
  trayReasonStarting: "服務啟動中",
  trayWaitingForDatabaseWriter: "另一個程式正在寫入資料庫（可能是上次被中斷的更新，或其他工具），App 正在等它結束…",
  trayReasonNeedsRepair: "服務需要修復",
  trayReasonStopped: "服務未執行",
  trayTooltipManaged: "Work Intelligence：服務執行中",
  trayTooltipNeedsRepair: "Work Intelligence：需要修復",
  trayBackgroundHint: "Work Intelligence 會在{location}繼續執行。",
  trayLocationMac: "選單列",
  trayLocationWindows: "通知區",
  trayLocationOther: "系統匣",
  tabLabels: { setup: "首次設定", status: "狀態", agent: "Agent", settings: "設定", data: "資料", diagnostics: "診斷" },
  tabListLabel: "Work Intelligence 分頁",
  tabAttentionLabel: "待處理",
  tabBusyLabel: "進行中",
  moreActions: "更多操作",
  statusOpenData: "前往「資料」分頁",
  recoveryHeading: "上次被中斷的操作",
  recoveryNotices: {
    "journal-unreadable":
      "App 上次留下的操作紀錄無法讀取，已移到一旁。這代表更早之前被中斷的操作（例如切換資料庫或還原備份）可能沒有完成，App 無法確認資料目前處於哪個狀態，所以先沒有自動啟動服務，也沒有改動任何資料。",
    "port-kept":
      "上次變更連接埠時 App 被中斷，已確認仍使用原連接埠 {port}。新的連接埠 {attempted} 沒有生效，資料沒有被改動。",
    "port-applied": "上次變更連接埠時 App 被中斷，但新的連接埠 {port} 已經生效。",
    "db-kept": "上次切換資料庫時 App 被中斷，切換沒有生效，仍使用原本的資料庫，資料沒有被改動。",
    "db-applied": "上次切換資料庫時 App 被中斷，但切換已經完成，現在使用的是你選的資料庫。",
    "copy-removed": "上次複製資料庫到本機磁碟時 App 被中斷，已清除未完成的副本，原本的資料庫沒有被改動。",
    "copy-kept": "上次複製資料庫到本機磁碟時 App 被中斷，本機留下了 {file}。App 沒有刪除它，原本的資料庫沒有被改動。",
    "legacy-present": "上次停用舊的登入服務時 App 被中斷，舊的登入服務仍在，App 沒有動它。",
    "legacy-disabled": "上次停用舊的登入服務時 App 被中斷，但舊的登入服務已經停用。",
    "agent-interrupted": "上次設定 Agent 時 App 被中斷，未完成的變更已經還原或補完。",
    "upgrade-interrupted": "上次更新資料庫時 App 被結束或中斷，更新沒有完成。資料庫仍是更新前的版本，資料沒有被改動。",
    "upgrade-finished":
      "上次更新資料庫時 App 在更新完成後、服務啟動前被結束或中斷。資料庫已經是新版本，不需要再更新一次。",
    "upgrade-other-service":
      "上次更新資料庫時 App 被結束或中斷，更新沒有完成，資料庫仍是更新前的版本。舊的登入服務仍在執行並使用這個資料庫，所以 App 沒有接手服務，也沒有自動啟動。",
    "needs-repair":
      "上次{operation}時 App 被中斷，無法確認資料目前處於哪個狀態，所以 App 先沒有自動啟動服務，也沒有改動任何資料。",
  },
  recoveryNextSteps: {
    "journal-unreadable":
      "請在「狀態」分頁確認服務與資料庫是否正常；如果資料看起來不對，可以到「資料」分頁選擇資料庫，或從備份還原。",
    "port-kept": "想改用新的連接埠，可以到「設定」分頁再變更一次。",
    "port-applied": "可以到「設定」分頁確認目前的連接埠。",
    "db-kept": "想改用另一個資料庫，可以到「資料」分頁再選一次。",
    "db-applied": "可以到「資料」分頁確認目前使用的資料庫。",
    "copy-removed": "想再複製一次，可以到「資料」分頁按「複製到本機磁碟並改用」。",
    "copy-kept": "確認不需要後，可以自行刪除這個檔案。想再複製一次，可以到「資料」分頁按「複製到本機磁碟並改用」。",
    "legacy-present": "想再試一次，可以在「狀態」分頁按「停用舊的登入服務…」。",
    "legacy-disabled": "不需要再做任何事。",
    "agent-interrupted": "請到「Agent」分頁確認各 Agent 的狀態，需要時再設定一次。",
    "upgrade-interrupted": "準備好時，在「狀態」分頁按「先備份再更新資料庫」再更新一次。",
    "upgrade-finished": "不需要再做任何事，服務會照常啟動。",
    "upgrade-other-service":
      "想改由 App 執行服務並更新資料庫，先在「狀態」分頁按「停用舊的登入服務…」，再按「重試啟動」。",
    "needs-repair": "請在「狀態」分頁按「重試啟動」；若仍無法啟動，可以到「資料」分頁選擇資料庫。",
  },
  recoveryOperationNames: {
    takeover: "啟動服務",
    restart: "重新啟動服務",
    "change-port": "變更連接埠",
    "change-db": "切換資料庫",
    "apply-agent": "設定 Agent",
    restore: "還原資料庫",
    maintenance: "整理資料庫",
    "legacy-disable": "停用舊的登入服務",
  },
  recoveryOpenTab: "前往「{tab}」分頁",
  recoveryDismiss: "知道了",
  menuAbout: "關於 {name}",
  menuEdit: "編輯",
  menuWindow: "視窗",
  menuCloseWindow: "關閉視窗",
  quitTitle: "退出 Work Intelligence？",
  quitMessage: "退出後不會每日備份。",
  quitLastBackup: "最後成功備份：{time}",
  quitNoBackup: "尚無成功備份",
  quitUnknownBackup: "無法確認最後成功備份的時間",
  quitConfirm: "退出",
  quitCancel: "取消",
  notifyTitle: "Work Intelligence 待處理",
  startupFailedTitle: "Work Intelligence 無法啟動",
  startupFailedMessage:
    "找不到這個使用者的應用程式資料夾（Windows 為 AppData），App 必須關閉，資料沒有任何變更。請確認使用者設定檔完整後再開啟。",
  journalNewerVersion:
    "這個資料夾的操作紀錄是由較新版本的 Work Intelligence 寫入的，這個版本無法讀取。為了不影響資料，App 沒有自動啟動服務，也沒有改動任何資料。請先更新 App，再開啟一次。",
  notifyBody: "{title}。請開啟 App 的「狀態」分頁。",
  repairIntro: "服務沒有正常執行。下面列出目前的狀況和可以做的事。",
  repairServiceHeading: "服務",
  repairDatabaseHeading: "資料庫",
  repairErrorsHeading: "最近的錯誤",
  repairNoErrors: "沒有紀錄到錯誤。",
  repairNoDatabase: "尚未設定資料庫。",
  repairCandidates: "你選擇的資料庫",
  repairConfirmCandidate: "使用這個資料庫並重試",
  repairBusy: "處理中…",
  repairBusyOperation: "App 正在處理另一項操作，請稍後再試。",
  repairBusyWhat: {
    takeover: "啟動服務",
    restart: "重新啟動服務",
    "change-port": "變更連接埠",
    "change-db": "切換資料庫",
    "apply-agent": "設定 Agent",
    restore: "還原備份",
    maintenance: "整理資料庫",
    "legacy-disable": "停用舊的登入服務",
    "copy-to-local": "複製資料庫到本機磁碟",
    "login-item": "變更登入時自動啟動",
    "backup-directory": "更換備份位置",
  },
  repairBusyNamed: "App 正在{what}，請等它完成後再試。沒有變更任何資料。",
  repairBusyActivity: "Dashboard 正在匯入、備份、匯出或刪除資料，請等它完成後再試。沒有變更任何資料。",
  repairBusyUnknown: "暫時無法確認 Dashboard 是否正在處理資料，請稍後再試。沒有變更任何資料。",
  repairConfirmMigrate: "同意更新資料庫結構，使用這個資料庫並重試",
  repairMigrationNote: "這個資料庫需要更新結構才能使用；更新前會先備份。",
  repairOwnMigrationNote: "資料庫需要更新才能在這個版本使用，更新前會自動備份。",
  repairOwnMigrationCopyNote:
    "資料庫需要更新才能在這個版本使用，但它所在的位置不能直接更新。App 會先把它複製到本機資料夾，更新複本後改用它；原本的檔案不會被改動。",
  actionApproveMigration: "先備份再更新資料庫",
  actionCopyAndMigrate: "複製到本機資料夾後更新",
  actionUndoUnfinishedChange: "撤銷沒有完成的變更",
  actionUndoAndCheck: "撤銷沒有完成的變更後重新檢查",
  unfinishedChangeUndone: "已撤銷那筆沒有完成的變更。資料庫是那次寫入開始之前的狀態。",
  unfinishedChange: {
    allowed:
      "資料庫旁有一個檔名結尾是「-journal」的檔案，是某次寫入中途被中斷留下的。在撤銷這筆變更之前，App 讀不到資料庫的內容，也沒有寫入任何東西。按「撤銷沒有完成的變更」，SQLite 會把資料庫恢復到那次寫入開始之前的狀態。如果你在那之後手動換過這個資料庫檔案（例如把備份複製到這個位置），這個檔案就不屬於現在的資料庫，請不要撤銷，改按「從備份還原」。",
    wal: "資料庫旁同時有「-journal」和「-wal」兩個檔案，SQLite 自己不會留下這種組合，所以這兩個檔案至少有一個不屬於現在的資料庫。App 不會撤銷它，也沒有寫入任何東西。請按「從備份還原」；目前這組檔案會改名保留在同一個資料夾。",
    location:
      "資料庫旁有一筆沒有完成的變更。在這個位置，它可能是另一台電腦或同步工具留下的，所以 App 不會在這裡撤銷它，也沒有寫入任何東西。請在平常寫入這個資料庫的那台電腦上開啟一次，或按「從備份還原」。",
  },
  candidateUnfinishedChange: {
    allowed:
      "旁邊有一個檔名結尾是「-journal」的檔案，是某次寫入中途被中斷留下的。在撤銷這筆變更之前，App 讀不到它的內容，也沒有寫入任何東西。按「撤銷沒有完成的變更後重新檢查」，SQLite 會把它恢復到那次寫入開始之前的狀態。如果你在那之後手動換過這個檔案，這個「-journal」就不屬於它，請不要撤銷。",
    wal: "旁邊同時有「-journal」和「-wal」兩個檔案，SQLite 自己不會留下這種組合，所以這兩個檔案至少有一個不屬於這個資料庫。App 不會撤銷它，也沒有寫入任何東西，所以不能使用這個檔案。",
    location:
      "旁邊有一筆沒有完成的變更（-journal 檔）。在這個位置，它可能是另一台電腦或同步工具留下的，所以 App 不會在這裡撤銷它，也沒有寫入任何東西。請在平常寫入它的那台電腦上開啟一次，再回來重新檢查。",
  },
  migrationWorking:
    "正在備份並更新資料庫。資料多時可能要幾分鐘，請讓 App 繼續執行。更新在最後一步一次存入：存入之前結束 App，資料庫維持更新前的版本，下次開啟可以再更新；存入之後結束 App，資料庫保留新版本，不需要再更新一次。",
  migrationDone: "資料庫已更新，更新前的備份放在備份資料夾。",
  repairCandidateNotUsable: "這個資料庫目前不能使用。",
  quitStopIncompleteTitle: "背景服務可能仍在執行",
  quitStopIncompleteMessage:
    "無法確認 Work Intelligence 的背景服務已完全停止。若稍後仍無法重新開啟，請在工作管理員或活動監視器中結束它，或重新啟動電腦。細節已寫入記錄檔。",
  quitStopIncompleteOk: "知道了",
  repairDone: "已完成。",
  databaseChangedDone: "已完成。已經開著的 Agent 仍會寫入原本的資料庫，請關閉後重新開啟，才會改用新的。",
  repairRecovered: "✓ 已恢復",
  repairRecoveredHint: "資料庫已可使用，正在為你開啟 Dashboard。",
  repairProjectCount: "{count} 個專案",
  repairProjectCountLabel: "專案數",
  notifyRecoveredTitle: "Work Intelligence 已可使用",
  notifyRecoveredBody: "資料庫已恢復，正在開啟 Dashboard。",
  repairFailedGeneric: "這個動作沒有完成，請再試一次。",
  actionRetry: "重試啟動",
  actionChooseDatabase: "選擇資料庫…",
  actionOpenDatabaseFolder: "開啟資料庫資料夾",
  actionOpenBackups: "開啟備份資料夾",
  actionOpenLogs: "開啟紀錄資料夾",
  actionExport: "匯出診斷資訊…",
  agentsTooLargeNote: "檔案過大，無法顯示差異",
  agentsAckUndiffable: "我了解有檔案無法顯示差異",
  legacyActiveNoOverrideHint:
    "為了避免兩個後端同時使用同一份資料庫，App 沒有啟動自己的後端。請在「狀態」分頁停用舊的登入服務，或改選另一份資料庫。",
  ownerLabel: "服務狀態",
  backendLabel: "背景程序",
  databaseStatusLabel: "資料庫狀態",
  lastBackupLabel: "最後成功備份",
  owners: {
    UNCONFIGURED: "尚未設定",
    EXTERNAL: "由外部管理",
    PREPARING: "準備中",
    QUIESCING: "停止舊服務中",
    STARTING: "啟動中",
    MANAGED: "由本 App 管理",
    NEEDS_REPAIR: "需要修復",
  },
  backends: { running: "執行中", starting: "啟動中", stopped: "未執行", crashed: "意外結束" },
  databaseStatuses: {
    ok: "可以使用",
    missing: "找不到檔案",
    offline: "儲存位置離線",
    denied: "沒有讀取權限",
    unreadable: "無法讀取",
    busy: "另一個程式正在使用",
    "needs-recovery": "有沒有完成的變更",
    "unsupported-schema": "版本不支援",
    "needs-migration": "需要更新資料庫",
    "update-unfinished": "更新沒有完成",
    unknown: "尚未檢查",
  },
  errors: {
    LEGACY_SERVICE_ACTIVE: {
      title: "舊的登入服務也在使用這份資料庫",
      hint: "為了避免兩個後端同時使用同一份資料庫，App 沒有啟動自己的後端。請在「狀態」分頁停用舊的登入服務，或對目前的資料庫選擇「仍要啟動」。",
    },
    DB_MISSING: {
      title: "找不到資料庫檔案",
      hint: "檔案可能被移動或刪除。請選擇資料庫，或到「資料」分頁 → 「從備份還原」。",
    },
    DB_OFFLINE: { title: "資料庫所在的儲存位置離線", hint: "請接上外接硬碟或網路磁碟後重試。" },
    DB_BUSY: {
      title: "另一個程式正在使用資料庫",
      hint: "資料庫沒有問題：另一個程式（例如 Agent 的 MCP）暫時鎖住了它。App 會自動再試；也可以稍後在「狀態」分頁重試。",
    },
    DB_PERMISSION: { title: "沒有權限讀取資料庫", hint: "請確認檔案的存取權限後重試。" },
    SETTINGS_NOT_WRITTEN: {
      title: "設定沒有寫入，這次切換沒有生效",
      hint: "App 已停下剛啟動的服務。請確認磁碟空間與 App 資料夾的權限後再試一次。",
    },
    DB_NEEDS_RECOVERY: {
      title: "資料庫旁有一筆沒有完成的變更",
      hint: "資料庫旁有一個檔名結尾是「-journal」的檔案，是某次寫入中途被中斷留下的。在撤銷這筆變更之前，App 讀不到資料庫的內容，也沒有寫入任何東西。可以怎麼做，見「資料庫」卡片的說明。",
    },
    DB_DISK_FULL: {
      title: "磁碟空間不夠更新資料庫",
      hint: "更新前會先寫一份備份（已有相同資料的備份時會沿用那一份，不會多留一份），更新過程也需要暫存空間，完成或取消後歸還。請先釋放資料庫、備份資料夾與 SQLite 暫存資料夾所在磁碟的空間。",
    },
    DB_IDENTITY_CHANGED: { title: "資料庫已不是先前確認的那一份", hint: "檔案可能被取代。請重新選擇並確認資料庫。" },
    DB_INTEGRITY_CHECK_FAILED: {
      title: "資料庫檢查沒有通過",
      hint: "舊的登入服務停下後，這份資料庫的檢查發現問題，App 沒有開啟它。請到「資料」分頁 → 「從備份還原」，或選擇另一份資料庫。",
    },
    DB_STORAGE_NETWORK: {
      title: "資料庫放在網路磁碟上",
      hint: "SQLite 在網路磁碟上可能損壞資料，所以 App 沒有使用它。請把資料庫複製到這台電腦的本機磁碟，再選擇複製後的檔案。",
    },
    DIAGNOSTICS_SCAN_FAILED: {
      title: "無法產生診斷資訊",
      hint: "最後的檢查仍發現可能的個人資訊或授權碼，為了安全沒有產生檔案。請回報這個代碼，不要附上原始記錄。",
    },
    SCHEMA_TOO_NEW: { title: "資料庫比這個版本新", hint: "請更新 Work Intelligence 後重試。" },
    SCHEMA_UPDATE_NOT_APPROVED: {
      title: "資料庫需要更新",
      hint: "這個版本要先更新資料庫的結構才能使用。",
    },
    SCHEMA_MIGRATION_BLOCKED: {
      title: "資料庫更新沒有完成",
      hint: "更新時發生錯誤。請確認資料庫所在的磁碟正常，檔案沒有被其他程式（例如防毒軟體）鎖住；重試仍然失敗時，請更新 Work Intelligence，或在「診斷」分頁匯出診斷資訊回報。",
    },
    SCHEMA_MIGRATION_BACKUP_FAILED: {
      title: "更新前的備份沒有寫成",
      hint: "備份沒有寫成時，App 不會更新資料庫。請在「資料」分頁按「開啟備份資料夾」，確認資料夾存在、可以寫入、空間足夠；也可以在「設定」分頁更換備份位置。",
    },
    SCHEMA_TIMES_UNREADABLE: {
      title: "資料庫裡有這個版本讀不出來的時間",
      hint: "有些時間值這個版本無法保存，所以更新停下了。App 內沒有修正它們的操作，再更新一次也會在同一處停下。修正方式見說明文件「疑難排解」的「升級停在「The database upgrade stopped …」」一節，需要開發者工具；也可以在「診斷」分頁匯出診斷資訊回報。",
    },
    SCHEMA_TEXT_ENCODING_UNSUPPORTED: {
      title: "這個版本不支援這份資料庫的文字編碼",
      hint: "資料庫的文字不是以 UTF-8 儲存，這個版本無法更新它。App 內沒有可以處理的操作；請在「資料」分頁選擇其他資料庫，或在「診斷」分頁匯出診斷資訊回報。",
    },
    SCHEMA_UPGRADE_REVOKED: {
      title: "這次資料庫更新已撤回",
      hint: "App 啟動時的復原撤回了這次資料庫更新。",
    },
    SCHEMA_UPGRADE_UNCONFIRMED: {
      title: "無法確認這次資料庫更新是否仍要進行",
      hint: "App 讀不到自己的操作紀錄，無法確認這次更新仍然有效，所以停下了更新。",
    },
    PORT_OCCUPIED_BY_OTHER: {
      title: "連接埠被其他程式占用",
      hint: "請關閉占用的程式，或在「設定」分頁的「連接埠」區塊換一個連接埠。",
    },
    PORT_NOT_PERMITTED: {
      title: "系統不允許使用這個連接埠",
      hint: "作業系統沒有讓 Work Intelligence 使用這個連接埠（例如 Windows 保留的連接埠範圍）。請在「連接埠」區塊換一個連接埠。",
    },
    PORT_NOT_RELEASED: { title: "連接埠尚未釋放", hint: "稍等幾秒後重試。" },
    RUNTIME_MISSING: { title: "找不到執行環境", hint: "安裝可能不完整。請重新安裝 Work Intelligence。" },
    RUNTIME_UNSAFE_PERMISSIONS: {
      title: "執行環境資料夾的權限不安全",
      hint: "Work Intelligence 的執行環境資料夾允許其他帳號修改，為了安全不會啟動。請重新安裝 Work Intelligence，或請系統管理員還原資料夾權限（只保留你自己、SYSTEM 與系統管理員可寫入）後再試。",
    },
    RUNTIME_ACL_UNREADABLE: {
      title: "無法檢查執行環境資料夾的權限",
      hint: "無法讀取資料夾權限（PowerShell 可能被原則封鎖或逾時），所以沒有啟動服務。請確認 PowerShell 可以執行，或請系統管理員協助後重試；你的資料沒有被改動。",
    },
    RUNTIME_POINTER_MISSING: {
      title: "找不到執行環境的版本指標",
      hint: "安裝可能不完整。請重新安裝 Work Intelligence。",
    },
    RUNTIME_POINTER_INVALID: {
      title: "執行環境的版本指標無效",
      hint: "指標檔案可能已損毀。請重新安裝 Work Intelligence。",
    },
    RUNTIME_MANIFEST_INVALID: {
      title: "執行環境的清單無效",
      hint: "清單檔案可能已損毀。請重新安裝 Work Intelligence。",
    },
    RUNTIME_FILE_MISSING: {
      title: "執行環境缺少檔案",
      hint: "有檔案被刪除或安裝不完整。請重新安裝 Work Intelligence。",
    },
    RUNTIME_FILE_UNEXPECTED: {
      title: "執行環境多了不明的檔案",
      hint: "資料夾內有不屬於安裝內容的檔案。請重新安裝 Work Intelligence。",
    },
    RUNTIME_FILE_TAMPERED: {
      title: "執行環境的檔案內容已被改動",
      hint: "檔案與安裝時不一致，為了安全不會啟動。請重新安裝 Work Intelligence。",
    },
    RUNTIME_SYMLINK_REJECTED: {
      title: "執行環境含有不允許的捷徑",
      hint: "為了安全不會啟動。請重新安裝 Work Intelligence。",
    },
    RUNTIME_ACTION_NOT_ALLOWED: {
      title: "執行環境不允許這個動作",
      hint: "請更新或重新安裝 Work Intelligence 後再試。",
    },
    RUNTIME_KIND_NOT_ALLOWED: {
      title: "不允許這種執行環境",
      hint: "請更新或重新安裝 Work Intelligence 後再試。",
    },
    RUNTIME_ALREADY_INSTALLED: {
      title: "這個執行環境已經安裝",
      hint: "請重試；若持續發生請重新安裝 Work Intelligence。",
    },
    RUNTIME_BUNDLE_INVALID: {
      title: "App 內附的執行環境無效",
      hint: "安裝檔可能已損毀。請重新下載並安裝 Work Intelligence。",
    },
    RUNTIME_IN_USE: {
      title: "執行環境正被使用，無法更新",
      hint: "請先關閉正在使用 Work Intelligence 的 Agent（Codex、Claude Code 等），再按重試。",
    },
    RUNTIME_INSTALL_FAILED: {
      title: "無法準備執行環境",
      hint: "請確認磁碟空間與資料夾權限，並暫時排除防毒軟體對 Work Intelligence 資料夾的掃描後重試；若持續發生請重新安裝。",
    },
    SERVICE_IDENTITY_MISMATCH: { title: "連接埠上的服務不是本 App 啟動的", hint: "請關閉占用的程式後重試。" },
    CHILD_START_TIMEOUT: { title: "服務沒有在時限內啟動", hint: "請稍後重試；若持續發生請匯出診斷資訊。" },
    CHILD_PROTOCOL_ERROR: { title: "服務回應異常", hint: "請重試；若持續發生請匯出診斷資訊。" },
    CHILD_EXITED: { title: "服務意外結束", hint: "請重試；若持續發生請匯出診斷資訊。" },
    REPAIR_REQUIRED: { title: "需要修復", hint: "請匯出診斷資訊，或重新選擇資料庫。" },
  },
  upgradeStop: {
    titles: {
      SCHEMA_MIGRATION_BLOCKED: {
        unchanged: "資料庫更新失敗，已整個取消",
        unconfirmed: "資料庫更新失敗，無法確認是否已還原",
        upgraded: "資料庫已是新版本，還沒完成最後一步",
      },
      DB_DISK_FULL: {
        unchanged: "磁碟空間不夠，資料庫更新已整個取消",
        unconfirmed: "磁碟空間不夠，無法確認資料庫更新是否已還原",
        upgraded: "磁碟空間不夠，資料庫已是新版本但還沒完成最後一步",
      },
      DB_BUSY: {
        unchanged: "另一個程式鎖住了資料庫，更新已整個取消",
        unconfirmed: "另一個程式鎖住了資料庫，無法確認更新是否已還原",
        upgraded: "另一個程式鎖住了資料庫，資料庫已是新版本但還沒完成最後一步",
      },
    },
    reasons: {
      DB_BUSY:
        "另一個程式（例如 Agent 的 MCP）一直鎖住資料庫，App 等不到更新需要的寫入權。請等那個程式結束，或先關閉它。",
    },
    database: {
      unchanged: "你的資料沒有被改動，資料庫仍是更新前的版本。",
      unconfirmed:
        "無法確認資料庫是否仍是更新前的版本。重新開啟時，SQLite 會先還原沒有完成的變更；仍然無法開啟時，請到「資料」分頁 →「從備份還原」。",
      upgraded: "資料庫已經是新版本，只差最後切換寫入模式；重新開啟時 App 會接著完成，不會再更新一次。",
    },
    backup: {
      none: "",
      kept: "這次用的更新前備份留在備份資料夾，大小和資料庫差不多。同樣的資料再更新時會沿用這一份，不會多留一份；資料庫可以正常開啟後，可以在 Dashboard 的「管理 → 備份與還原」刪除這份「資料庫遷移前」備份。",
    },
    offers: {
      update: "請在「狀態」分頁按「先備份再更新資料庫」；更新前會自動備份。",
      retry: "請在「狀態」分頁按「重試啟動」。",
      copy: "這份資料庫所在的位置不能直接更新：請按「複製到本機資料夾後更新」，App 會更新複本後改用它。",
    },
    separator: "",
  },
};

const en: ShellMessages = {
  appName: "Work Intelligence",
  trayOpenDashboard: "Open Dashboard",
  trayOpenApp: "Open {name}…",
  trayQuit: "Quit (no daily backup after quitting)",
  trayDisabledTemplate: "{label} ({reason})",
  trayReasonStarting: "service is starting",
  trayWaitingForDatabaseWriter:
    "Another program is writing to the database (the interrupted update, or another tool); the App is waiting for it to finish…",
  trayReasonNeedsRepair: "service needs repair",
  trayReasonStopped: "service is not running",
  trayTooltipManaged: "Work Intelligence: service running",
  trayTooltipNeedsRepair: "Work Intelligence: needs repair",
  trayBackgroundHint: "Work Intelligence keeps running in the {location}.",
  trayLocationMac: "menu bar",
  trayLocationWindows: "notification area",
  trayLocationOther: "system tray",
  tabLabels: {
    setup: "Setup",
    status: "Status",
    agent: "Agent",
    settings: "Settings",
    data: "Data",
    diagnostics: "Diagnostics",
  },
  tabListLabel: "Work Intelligence sections",
  tabAttentionLabel: "Needs attention",
  tabBusyLabel: "In progress",
  moreActions: "More actions",
  statusOpenData: "Open the Data tab",
  recoveryHeading: "An operation was interrupted last time",
  recoveryNotices: {
    "journal-unreadable":
      "The App's record of earlier operations could not be read and was set aside. An operation that was interrupted earlier (for example switching the database or restoring a backup) may not have finished, and the App cannot confirm what state your data is in. So it did not start the service by itself and did not change any data.",
    "port-kept":
      "The App was interrupted while changing the port last time. Confirmed: it still uses the original port {port}. The new port {attempted} did not take effect, and your data was not changed.",
    "port-applied":
      "The App was interrupted while changing the port last time, but the new port {port} did take effect.",
    "db-kept":
      "The App was interrupted while switching the database last time. The switch did not take effect: the original database is still in use and your data was not changed.",
    "db-applied":
      "The App was interrupted while switching the database last time, but the switch had finished: the database you chose is now in use.",
    "copy-removed":
      "The App was interrupted while copying the database to the local disk last time. The unfinished copy was removed and the original database was not changed.",
    "copy-kept":
      "The App was interrupted while copying the database to the local disk last time, and {file} was left on the local disk. The App did not delete it, and the original database was not changed.",
    "legacy-present":
      "The App was interrupted while turning off the old login service last time. The old login service is still there and the App did not touch it.",
    "legacy-disabled":
      "The App was interrupted while turning off the old login service last time, but the old login service is now turned off.",
    "agent-interrupted":
      "The App was interrupted while setting up an Agent last time. The unfinished changes were reverted or completed.",
    "upgrade-interrupted":
      "The App was quit or interrupted while updating the database last time, so the update did not finish. The database is still the version from before the update, and your data was not changed.",
    "upgrade-finished":
      "The App was quit or interrupted last time after the database update finished and before the service started. The database is already the new version and does not need another update.",
    "upgrade-other-service":
      "The App was quit or interrupted while updating the database last time, so the update did not finish and the database is still the version from before the update. The old login service is still running and using this database, so the App did not take over the service or start it by itself.",
    "needs-repair":
      "The App was interrupted during the last attempt to {operation}, and it cannot confirm what state your data is in. So the App did not start the service by itself and did not change any data.",
  },
  recoveryNextSteps: {
    "journal-unreadable":
      "Check on the Status tab that the service and database look right. If your data looks wrong, choose a database on the Data tab or restore from a backup.",
    "port-kept": "To use the new port, change it again on the Settings tab.",
    "port-applied": "You can check the current port on the Settings tab.",
    "db-kept": "To use another database, choose it again on the Data tab.",
    "db-applied": "You can check the database in use on the Data tab.",
    "copy-removed": 'To copy again, choose "Copy to local disk and switch" on the Data tab.',
    "copy-kept":
      'Delete the file yourself once you are sure you do not need it. To copy again, choose "Copy to local disk and switch" on the Data tab.',
    "legacy-present": 'To try again, choose "Turn off the old login service…" on the Status tab.',
    "legacy-disabled": "There is nothing more to do.",
    "agent-interrupted": "Check each Agent's state on the Agent tab and set it up again if needed.",
    "upgrade-interrupted":
      'When you are ready, choose "Back up and update database" on the Status tab to update again.',
    "upgrade-finished": "There is nothing more to do; the service starts as usual.",
    "upgrade-other-service":
      'To have the App run the service and update the database, choose "Turn off the old login service…" on the Status tab, then "Retry start".',
    "needs-repair":
      'Choose "Retry start" on the Status tab; if it still cannot start, choose a database on the Data tab.',
  },
  recoveryOperationNames: {
    takeover: "start the service",
    restart: "restart the service",
    "change-port": "change the port",
    "change-db": "switch the database",
    "apply-agent": "set up an Agent",
    restore: "restore the database",
    maintenance: "maintain the database",
    "legacy-disable": "turn off the old login service",
  },
  recoveryOpenTab: "Open the {tab} tab",
  recoveryDismiss: "Got it",
  menuAbout: "About {name}",
  menuEdit: "Edit",
  menuWindow: "Window",
  menuCloseWindow: "Close Window",
  quitTitle: "Quit Work Intelligence?",
  quitMessage: "No daily backup will run after you quit.",
  quitLastBackup: "Last successful backup: {time}",
  quitNoBackup: "No successful backup yet",
  quitUnknownBackup: "Cannot confirm when the last successful backup was made",
  quitConfirm: "Quit",
  quitCancel: "Cancel",
  notifyTitle: "Work Intelligence needs attention",
  startupFailedTitle: "Work Intelligence cannot start",
  startupFailedMessage:
    "The App could not find this user's application data folder (AppData on Windows) and has to close. Nothing was changed. Check that the user profile is complete, then open the App again.",
  journalNewerVersion:
    "The App's record of operations was written by a newer version of Work Intelligence, which this version cannot read. To protect your data, the App did not start the service by itself and did not change any data. Update the App, then open it again.",
  notifyBody: "{title}. Open the Status tab in the App.",
  repairIntro: "The service is not running normally. Below is what is going on and what you can do.",
  repairServiceHeading: "Service",
  repairDatabaseHeading: "Database",
  repairErrorsHeading: "Recent errors",
  repairNoErrors: "No errors recorded.",
  repairNoDatabase: "No database is set up yet.",
  repairCandidates: "The database you chose",
  repairConfirmCandidate: "Use this database and retry",
  repairBusy: "Working…",
  repairBusyOperation: "The App is working on another operation. Try again in a moment.",
  repairBusyWhat: {
    takeover: "starting the service",
    restart: "restarting the service",
    "change-port": "changing the port",
    "change-db": "switching the database",
    "apply-agent": "setting up an Agent",
    restore: "restoring a backup",
    maintenance: "maintain the database",
    "legacy-disable": "disabling the old login service",
    "copy-to-local": "copying the database to the local disk",
    "login-item": "changing the start-at-login setting",
    "backup-directory": "changing the backup location",
  },
  repairBusyNamed: "The App is busy: {what}. Wait for it to finish, then try again. Nothing was changed.",
  repairBusyActivity:
    "The Dashboard is importing, backing up, exporting or deleting data. Wait for it to finish, then try again. Nothing was changed.",
  repairBusyUnknown:
    "The App could not confirm whether the Dashboard is working on data right now. Try again in a moment. Nothing was changed.",
  repairConfirmMigrate: "Allow a schema update, use this database and retry",
  repairMigrationNote: "This database needs a schema update before it can be used; a backup is made first.",
  repairOwnMigrationNote:
    "The database needs an update before this version can use it. It is backed up automatically before the update.",
  repairOwnMigrationCopyNote:
    "The database needs an update before this version can use it, but it cannot be updated where it is stored. The App copies it to a local folder, updates the copy and switches to it; the original file is not changed.",
  actionApproveMigration: "Back up and update database",
  actionCopyAndMigrate: "Copy to a local folder and update",
  actionUndoUnfinishedChange: "Undo the unfinished change",
  actionUndoAndCheck: "Undo the unfinished change and check again",
  unfinishedChangeUndone: "The unfinished change was undone. The database is as it was before that write began.",
  unfinishedChange: {
    allowed:
      "A file whose name ends in “-journal” is beside the database, left by a write that was cut off. Until that change is undone the App cannot read the database, and it has written nothing. Choose “Undo the unfinished change” and SQLite returns the database to how it was before that write began. If you replaced the database file by hand after that (for example by copying a backup to this location), the file does not belong to the current database: do not undo it; choose “Restore from backup” instead.",
    wal: "Both a “-journal” and a “-wal” file are beside the database. SQLite never leaves that combination itself, so at least one of the two does not belong to the current database. The App will not undo it and has written nothing. Choose “Restore from backup”; the current files are renamed and kept in the same folder.",
    location:
      "An unfinished change is beside the database. In this location it may have been left by another computer or by the sync tool, so the App will not undo it here and has written nothing. Open the database once on the computer that normally writes to it, or choose “Restore from backup”.",
  },
  candidateUnfinishedChange: {
    allowed:
      "A file whose name ends in “-journal” is beside it, left by a write that was cut off. Until that change is undone the App cannot read it, and it has written nothing. Choose “Undo the unfinished change and check again” and SQLite returns it to how it was before that write began. If you replaced this file by hand after that, the “-journal” does not belong to it: do not undo it.",
    wal: "Both a “-journal” and a “-wal” file are beside it. SQLite never leaves that combination itself, so at least one of the two does not belong to this database. The App will not undo it and has written nothing, so this file cannot be used.",
    location:
      "An unfinished change (a -journal file) is beside it. In this location it may have been left by another computer or by the sync tool, so the App will not undo it here and has written nothing. Open it once on the computer that normally writes to it, then check again.",
  },
  migrationWorking:
    "Backing up and updating the database. With a lot of data this can take several minutes; keep the App running. The update is saved in one final step: if you quit before it is saved, the database stays at the version from before the update and you can update it next time; if you quit after it is saved, the new version is kept and does not need another update.",
  migrationDone: "The database was updated. The backup made before the update is in the backups folder.",
  repairCandidateNotUsable: "This database cannot be used right now.",
  quitStopIncompleteTitle: "The background service may still be running",
  quitStopIncompleteMessage:
    "Work Intelligence could not confirm that its background service has fully stopped. If it will not reopen, end it in Task Manager or Activity Monitor, or restart the computer. Details are in the log file.",
  quitStopIncompleteOk: "OK",
  repairDone: "Done.",
  databaseChangedDone:
    "Done. Agents that are already open keep writing to the previous database; close and reopen them to use the new one.",
  repairRecovered: "✓ Recovered",
  repairRecoveredHint: "The database is ready to use. Opening the Dashboard for you.",
  repairProjectCount: "{count} projects",
  repairProjectCountLabel: "Projects",
  notifyRecoveredTitle: "Work Intelligence is ready",
  notifyRecoveredBody: "The database is back. Opening the Dashboard.",
  repairFailedGeneric: "That did not finish. Please try again.",
  actionRetry: "Retry start",
  actionChooseDatabase: "Choose database…",
  actionOpenDatabaseFolder: "Open database folder",
  actionOpenBackups: "Open backups folder",
  actionOpenLogs: "Open logs folder",
  actionExport: "Export diagnostics…",
  agentsTooLargeNote: "File too large to show a diff",
  agentsAckUndiffable: "I understand some files have no diff shown",
  legacyActiveNoOverrideHint:
    "To keep two backends off one database, the App did not start its own backend. Turn off the old login service in the Status tab, or choose another database.",
  ownerLabel: "Service",
  backendLabel: "Background process",
  databaseStatusLabel: "Database status",
  lastBackupLabel: "Last successful backup",
  owners: {
    UNCONFIGURED: "Not set up",
    EXTERNAL: "Managed elsewhere",
    PREPARING: "Preparing",
    QUIESCING: "Stopping the old service",
    STARTING: "Starting",
    MANAGED: "Managed by this app",
    NEEDS_REPAIR: "Needs repair",
  },
  backends: { running: "Running", starting: "Starting", stopped: "Not running", crashed: "Ended unexpectedly" },
  databaseStatuses: {
    ok: "Usable",
    missing: "File not found",
    offline: "Storage offline",
    denied: "No read permission",
    unreadable: "Cannot be read",
    busy: "In use by another program",
    "needs-recovery": "Has an unfinished change",
    "unsupported-schema": "Unsupported version",
    "needs-migration": "Needs update",
    "update-unfinished": "Update not finished",
    unknown: "Not checked yet",
  },
  errors: {
    LEGACY_SERVICE_ACTIVE: {
      title: "The old login service also uses this database",
      hint: "To keep two backends off one database, the App did not start its own backend. Turn off the old login service in the Status tab, or choose “Start anyway” for the current database.",
    },
    DB_MISSING: {
      title: "The database file was not found",
      hint: "It may have been moved or deleted. Choose a database, or open the Data tab → “Restore from backup”.",
    },
    DB_OFFLINE: {
      title: "The storage holding the database is offline",
      hint: "Reconnect the external or network drive and retry.",
    },
    DB_BUSY: {
      title: "Another program is using the database",
      hint: "Nothing is wrong with the database: another program (such as an Agent's MCP) has it locked for a moment. The App retries on its own; you can also retry from the Status tab later.",
    },
    DB_PERMISSION: { title: "No permission to read the database", hint: "Check the file's permissions and retry." },
    SETTINGS_NOT_WRITTEN: {
      title: "The settings were not written, so the switch did not take effect",
      hint: "The App stopped the service it had just started. Check the disk space and the App folder's permissions, then retry.",
    },
    DB_NEEDS_RECOVERY: {
      title: "An unfinished change is beside the database",
      hint: "A file whose name ends in “-journal” is beside the database, left by a write that was cut off. Until that change is undone the App cannot read the database, and it has written nothing. What you can do is on the Database card.",
    },
    DB_DISK_FULL: {
      title: "Not enough disk space to update the database",
      hint: "The update first writes a backup (when a backup of the same data is already there, that one is used again and no extra one is kept) and also needs temporary space, which it gives back when it finishes or is cancelled. Free space on the disks that hold the database, the backups folder and SQLite's temporary folder first.",
    },
    DB_IDENTITY_CHANGED: {
      title: "The database is no longer the one you confirmed",
      hint: "The file may have been replaced. Choose and confirm the database again.",
    },
    DB_INTEGRITY_CHECK_FAILED: {
      title: "The database did not pass its check",
      hint: "After the old login service stopped, a check of this database found a problem, so the App did not open it. Open the Data tab → “Restore from backup”, or choose another database.",
    },
    DB_STORAGE_NETWORK: {
      title: "The database is on a network drive",
      hint: "SQLite can corrupt data on a network drive, so the App did not use it. Copy the database to a local disk on this computer, then choose the copy.",
    },
    DIAGNOSTICS_SCAN_FAILED: {
      title: "The diagnostics could not be prepared",
      hint: "A final check still found what may be personal information or a secret, so no file was made. Report this code, and do not attach raw logs.",
    },
    SCHEMA_TOO_NEW: { title: "The database is newer than this version", hint: "Update Work Intelligence and retry." },
    SCHEMA_UPDATE_NOT_APPROVED: {
      title: "The database needs an update",
      hint: "This version can use the database only after its structure is updated.",
    },
    SCHEMA_MIGRATION_BLOCKED: {
      title: "The database update did not finish",
      hint: "An error stopped the update. Check that the disk holding the database works and that no other program (such as antivirus software) locks the file. If retrying keeps failing, update Work Intelligence, or export diagnostics on the Diagnostics tab and report it.",
    },
    SCHEMA_MIGRATION_BACKUP_FAILED: {
      title: "The pre-update backup could not be written",
      hint: "The App does not update the database without that backup. On the Data tab, choose “Open backups folder” and check that the folder exists, can be written to and has room; you can also change the backup location on the Settings tab.",
    },
    SCHEMA_TIMES_UNREADABLE: {
      title: "The database holds times this version cannot read",
      hint: "Some time values cannot be kept by this version, so the update stopped. The App has no step to fix them, and updating again would stop at the same place. The troubleshooting guide explains the fix, which needs developer tools, in the section “升級停在「The database upgrade stopped …」”; you can also export diagnostics on the Diagnostics tab and report it.",
    },
    SCHEMA_TEXT_ENCODING_UNSUPPORTED: {
      title: "This version does not support the database's text encoding",
      hint: "The database text is not stored as UTF-8, so this version cannot update it. The App has no step for this. Choose another database on the Data tab, or export diagnostics on the Diagnostics tab and report it.",
    },
    SCHEMA_UPGRADE_REVOKED: {
      title: "This database update was withdrawn",
      hint: "The App's start-up recovery withdrew this database update.",
    },
    SCHEMA_UPGRADE_UNCONFIRMED: {
      title: "It is not known whether this database update is still wanted",
      hint: "The App could not read its own operation record to confirm this update was still wanted, so it stopped the update.",
    },
    PORT_OCCUPIED_BY_OTHER: {
      title: "Another program is using the port",
      hint: "Close that program, or pick another port in the Port section of the Settings tab.",
    },
    PORT_NOT_PERMITTED: {
      title: "The system does not allow this port",
      hint: "The operating system did not let Work Intelligence use this port (for example a range Windows reserves). Pick another port in the Port section.",
    },
    PORT_NOT_RELEASED: { title: "The port is not released yet", hint: "Wait a few seconds and retry." },
    RUNTIME_MISSING: {
      title: "The runtime was not found",
      hint: "The installation may be incomplete. Reinstall Work Intelligence.",
    },
    RUNTIME_UNSAFE_PERMISSIONS: {
      title: "The runtime folder's permissions are not safe",
      hint: "Another account can modify Work Intelligence's runtime folder, so it was not started. Reinstall Work Intelligence, or ask your administrator to restore the folder permissions (only you, SYSTEM and Administrators may write), then retry.",
    },
    RUNTIME_ACL_UNREADABLE: {
      title: "The runtime folder's permissions could not be checked",
      hint: "The folder permissions could not be read (PowerShell may be blocked by policy or timed out), so the service was not started. Make sure PowerShell can run, or ask your administrator for help, then retry; your data was not changed.",
    },
    RUNTIME_POINTER_MISSING: {
      title: "The runtime version pointer was not found",
      hint: "The installation may be incomplete. Reinstall Work Intelligence.",
    },
    RUNTIME_POINTER_INVALID: {
      title: "The runtime version pointer is invalid",
      hint: "The pointer file may be damaged. Reinstall Work Intelligence.",
    },
    RUNTIME_MANIFEST_INVALID: {
      title: "The runtime manifest is invalid",
      hint: "The manifest file may be damaged. Reinstall Work Intelligence.",
    },
    RUNTIME_FILE_MISSING: {
      title: "The runtime is missing a file",
      hint: "A file was deleted or the installation is incomplete. Reinstall Work Intelligence.",
    },
    RUNTIME_FILE_UNEXPECTED: {
      title: "The runtime has an unexpected file",
      hint: "The folder holds a file that is not part of the installation. Reinstall Work Intelligence.",
    },
    RUNTIME_FILE_TAMPERED: {
      title: "A runtime file was changed",
      hint: "A file differs from what was installed, so it was not started. Reinstall Work Intelligence.",
    },
    RUNTIME_SYMLINK_REJECTED: {
      title: "The runtime contains a link that is not allowed",
      hint: "It was not started for safety. Reinstall Work Intelligence.",
    },
    RUNTIME_ACTION_NOT_ALLOWED: {
      title: "The runtime does not allow this action",
      hint: "Update or reinstall Work Intelligence, then retry.",
    },
    RUNTIME_KIND_NOT_ALLOWED: {
      title: "This kind of runtime is not allowed",
      hint: "Update or reinstall Work Intelligence, then retry.",
    },
    RUNTIME_ALREADY_INSTALLED: {
      title: "This runtime is already installed",
      hint: "Retry; if it keeps happening, reinstall Work Intelligence.",
    },
    RUNTIME_BUNDLE_INVALID: {
      title: "The runtime bundled with the app is invalid",
      hint: "The installer may be damaged. Download and install Work Intelligence again.",
    },
    RUNTIME_IN_USE: {
      title: "The runtime is in use and cannot be updated",
      hint: "Close the Agents that use Work Intelligence (Codex, Claude Code, ...) and retry.",
    },
    RUNTIME_INSTALL_FAILED: {
      title: "The runtime could not be prepared",
      hint: "Check free disk space and folder permissions, and pause antivirus scanning of the Work Intelligence folder, then retry. If it keeps happening, reinstall.",
    },
    SERVICE_IDENTITY_MISMATCH: {
      title: "The service on the port was not started by this app",
      hint: "Close the program using the port and retry.",
    },
    CHILD_START_TIMEOUT: {
      title: "The service did not start in time",
      hint: "Retry in a moment; if it keeps happening, export diagnostics.",
    },
    CHILD_PROTOCOL_ERROR: {
      title: "The service answered unexpectedly",
      hint: "Retry; if it keeps happening, export diagnostics.",
    },
    CHILD_EXITED: {
      title: "The service ended unexpectedly",
      hint: "Retry; if it keeps happening, export diagnostics.",
    },
    REPAIR_REQUIRED: { title: "Repair is needed", hint: "Export diagnostics, or choose the database again." },
  },
  upgradeStop: {
    titles: {
      SCHEMA_MIGRATION_BLOCKED: {
        unchanged: "The database update failed and was cancelled whole",
        unconfirmed: "The database update failed, and it is not known whether it was rolled back",
        upgraded: "The database has the new version, but the last step did not finish",
      },
      DB_DISK_FULL: {
        unchanged: "Not enough disk space; the database update was cancelled whole",
        unconfirmed: "Not enough disk space; it is not known whether the database update was rolled back",
        upgraded: "Not enough disk space; the database has the new version, but the last step did not finish",
      },
      DB_BUSY: {
        unchanged: "Another program has the database locked; the update was cancelled whole",
        unconfirmed: "Another program has the database locked; it is not known whether the update was rolled back",
        upgraded:
          "Another program has the database locked; the database has the new version, but the last step did not finish",
      },
    },
    reasons: {
      DB_BUSY:
        "Another program (such as an Agent's MCP) kept the database locked, and the App could not get the write access the update needs. Wait for that program to finish, or close it first.",
    },
    database: {
      unchanged: "Your data was not changed; the database is still at its earlier version.",
      unconfirmed:
        "It could not be confirmed that the database is still at its earlier version. When it is opened again, SQLite first rolls back the unfinished change; if it still cannot be opened, use the Data tab → “Restore from backup”.",
      upgraded:
        "The database already has the new version; only the final switch of its write mode is left. The App finishes it on the next start without updating again.",
    },
    backup: {
      none: "",
      kept: "The pre-update backup used by this attempt stays in the backups folder and is about as large as the database. An update of the same data uses it again and keeps no extra one. Once the database opens normally, you can delete that “Before database migration” backup under Manage → Backup and restore in the Dashboard.",
    },
    offers: {
      update: "Choose “Back up and update database” on the Status tab; a backup is made before the update.",
      retry: "Choose “Retry start” on the Status tab.",
      copy: "The database is in a place where it cannot be updated directly: choose “Copy to a local folder and update”, and the App updates a copy and switches to it.",
    },
    separator: " ",
  },
};

export function resolveShellLocale(systemLocale: string | undefined): ShellLocale {
  return typeof systemLocale === "string" && /^zh(?:[-_]|$)/i.test(systemLocale.trim()) ? "zh-TW" : "en";
}

export function shellMessages(locale: ShellLocale): ShellMessages {
  return locale === "zh-TW" ? zhTW : en;
}

export function formatMessage(template: string, values: Readonly<Record<string, string>>): string {
  return template.replace(/\{(\w+)\}/g, (placeholder, name: string) => values[name] ?? placeholder);
}

function asFailure(failure: ShellFailure | string): ShellFailure {
  return typeof failure === "string" ? { code: failure } : failure;
}

function upgradeStopRow({ code, upgrade }: ShellFailure): UpgradeStopRow | undefined {
  const row = (UPGRADE_STOPS as Readonly<Partial<Record<string, UpgradeStopRow>>>)[code];
  return row?.factsOnly && !upgrade ? undefined : row;
}

function offerOf(row: UpgradeStopRow, database: UpgradeStop["database"]): FailureOffer {
  return row.offer === "update" && database !== "unchanged" ? "retry" : row.offer;
}

/** What the App offers after this failure; `undefined` when the failure is not an upgrade stop. */
export function failureOffer(failure: ShellFailure | string): FailureOffer | undefined {
  const stop = asFailure(failure);
  const row = upgradeStopRow(stop);
  return row ? offerOf(row, stop.upgrade?.database ?? "unconfirmed") : undefined;
}

export function errorHintFor(
  messages: ShellMessages,
  failure: ShellFailure | string,
  startAnywayAvailable: boolean,
  updateButton: UpdateButton = "approve",
): string {
  if (asFailure(failure).code === "LEGACY_SERVICE_ACTIVE" && !startAnywayAvailable) {
    return messages.legacyActiveNoOverrideHint;
  }
  return errorMessageFor(messages, failure, updateButton).hint;
}

function offerSentence(text: UpgradeStopMessages, offer: FailureOffer, updateButton: UpdateButton): string {
  if (offer === "none") return "";
  if (offer === "retry") return text.offers.retry;
  if (updateButton === null) return "";
  return text.offers[updateButton === "copy" ? "copy" : "update"];
}

/** `updateButton`: the update button the App shows now; the `update` offer names that one, or none when none is shown. */
export function errorMessageFor(
  messages: ShellMessages,
  failure: ShellFailure | string,
  updateButton: UpdateButton = "approve",
): FailureMessage {
  const stop = asFailure(failure);
  const { code, upgrade } = stop;
  const entry = (messages.errors as Readonly<Record<string, ErrorMessage>>)[code] ?? messages.errors.REPAIR_REQUIRED;
  const row = upgradeStopRow(stop);
  if (!row) return { title: entry.title, hint: entry.hint, offer: "none" };
  const text = messages.upgradeStop;
  const database = upgrade?.database ?? "unconfirmed";
  const offer = offerOf(row, database);
  const sentences = [
    row.factsOnly ? text.reasons[code as FactsOnlyUpgradeStop] : entry.hint,
    text.database[database],
    upgrade ? text.backup[upgrade.backup] : "",
    offerSentence(text, offer, updateButton),
  ];
  return {
    title: (text.titles as Partial<Record<string, DatabaseTitles>>)[code]?.[database] ?? entry.title,
    hint: sentences.filter((sentence) => sentence.length > 0).join(text.separator),
    offer,
  };
}

export function busyReasonText(messages: ShellMessages, reason: RepairBusyReason | undefined): string {
  switch (reason?.source) {
    case "operation":
      return formatMessage(messages.repairBusyNamed, { what: messages.repairBusyWhat[reason.what] });
    case "activity":
      return messages.repairBusyActivity;
    case "unknown":
      return messages.repairBusyUnknown;
    default:
      return messages.repairBusyOperation;
  }
}
