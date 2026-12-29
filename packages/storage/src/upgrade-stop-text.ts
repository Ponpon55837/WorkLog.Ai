import { inEachLanguage, type LanguageText } from "@work-intelligence/shared/language-error";
import type { DisplayLanguage } from "../../../scripts/entry/display-language.mjs";
import type { BackupCopy, UpgradeVolume } from "./upgrade-space.js";

type Written<Facts extends unknown[]> = Record<DisplayLanguage, (...facts: Facts) => string>;
type VolumeName = UpgradeVolume["folders"][number]["name"];

function gibibytes(bytes: number): string {
  return (bytes / 1024 ** 3).toFixed(2);
}

/** The sizes and places of an upgrade refused for want of room; every size is in bytes. */
export interface SpaceShortfall {
  copy: BackupCopy;
  volume: VolumeName;
  directory: string;
  neededBytes: number;
  freeBytes: number;
  headroomBytes: number;
  backupBytes: number;
  temporaryBytes: number;
  /** The backups made before earlier updates, when the new one is compared with them. */
  earlier: { count: number; bytes: number };
  /** What the leftover WAL adds, or "". */
  leftoverJournal: LanguageText;
}

/** What became of an upgrade that did not commit. */
export interface UpgradeOutcome {
  unchanged: boolean;
  /** Bytes of the backup that stays. */
  backupBytes: number | undefined;
  /** This attempt's backup was taken back, for earlier ones are there. */
  withdrawn: boolean;
}

const VOLUME_NAME: Record<VolumeName, LanguageText> = {
  database: { "zh-TW": "資料庫", "en-US": "the database" },
  backup: { "zh-TW": "備份資料夾", "en-US": "the backup folder" },
  temporary: { "zh-TW": "暫存資料夾", "en-US": "the temporary folder" },
};

/** The clauses of the refusal, joined by `spaceShortfallText`. A clause ends as the next one needs. */
const SPACE = {
  needed: {
    "zh-TW": (size: string) => `約 ${size} GiB`,
    "en-US": (size: string) => `about ${size} GiB`,
  },
  only: {
    "zh-TW": (size: string) => `這個磁碟只有 ${size} GiB 可用`,
    "en-US": (size: string) => `this disk has only ${size} GiB free`,
  },
  temporaryHere: {
    "zh-TW": (size: string) =>
      `SQLite 的暫存資料夾也在這個磁碟上，建立索引時的暫存檔最多約 ${size} GiB，完成或取消後歸還；`,
    "en-US": (size: string) =>
      `SQLite's temporary folder is on this disk too, and its files for building indexes take up to about ${size} GiB, given back when the update completes or is cancelled; `,
  },
  compared: {
    "zh-TW": (size: string) => `更新前會先寫一份約 ${size} GiB 的備份和現有的比對，相同就不會留下`,
    "en-US": (size: string) =>
      `a backup of about ${size} GiB is written before the update and compared with the ones there, and is not kept when one is the same`,
  },
  comparedHere: {
    "zh-TW": () => "，比對時用的也是這些空間；",
    "en-US": () => ", and the comparison uses this same space; ",
  },
  backupHere: {
    "zh-TW": (size: string) => `更新前的備份約 ${size} GiB，會保留下來；`,
    "en-US": (size: string) => `the pre-update backup takes about ${size} GiB and is kept; `,
  },
  onDatabase: {
    "zh-TW": (needed: string, before: string, journal: string, headroom: string, only: string) =>
      `更新需要在資料庫所在磁碟暫時使用${needed}（${before}更新過程寫在資料庫旁的暫存最多約 ${journal} GiB，完成或取消後歸還；另外留 ${headroom} GiB 給系統），${only}`,
    "en-US": (needed: string, before: string, journal: string, headroom: string, only: string) =>
      `the update needs ${needed} for a while on the disk that holds the database (${before}its temporary files beside the database take up to about ${journal} GiB, given back when it completes or is cancelled; ${headroom} GiB more is left for the system), but ${only}`,
  },
  onTemporary: {
    "zh-TW": (needed: string, directory: string, temporary: string, headroom: string, only: string) =>
      `更新建立索引時，SQLite 會在暫存資料夾（${directory}）寫入暫存檔，最多約 ${temporary} GiB，完成或取消後歸還；加上留給系統的 ${headroom} GiB，需要${needed}，${only}`,
    "en-US": (needed: string, directory: string, temporary: string, headroom: string, only: string) =>
      `while the update builds indexes, SQLite writes files of up to about ${temporary} GiB to its temporary folder (${directory}), given back when the update completes or is cancelled; with ${headroom} GiB left for the system it needs ${needed}, but ${only}`,
  },
  onBackupCompared: {
    "zh-TW": (compared: string, needed: string, temporary: string, headroom: string, only: string) =>
      `${compared}；備份資料夾所在磁碟需要${needed}（${temporary}含留給系統的 ${headroom} GiB），${only}`,
    "en-US": (compared: string, needed: string, temporary: string, headroom: string, only: string) =>
      `${compared}; the disk that holds the backup folder needs ${needed} (${temporary}with ${headroom} GiB left for the system), but ${only}`,
  },
  earlierBackups: {
    "zh-TW": (count: number, total: string, removable: boolean) =>
      `。備份資料夾裡已有 ${count} 份這個資料庫的更新前備份，共約 ${total} GiB${removable ? "，不再需要的可以刪除" : ""}`,
    "en-US": (count: number, total: string, removable: boolean) =>
      `. The backup folder already holds ${count} pre-update ${count === 1 ? "backup" : "backups"} of this database, about ${total} GiB in all${removable ? "; you can delete the ones you no longer need" : ""}`,
  },
  onBackupKept: {
    "zh-TW": (needed: string, temporary: string, headroom: string, only: string) =>
      `更新前的備份需要在備份資料夾所在磁碟使用${needed}（${temporary}含留給系統的 ${headroom} GiB），${only}`,
    "en-US": (needed: string, temporary: string, headroom: string, only: string) =>
      `the pre-update backup needs ${needed} on the disk that holds the backup folder (${temporary}with ${headroom} GiB left for the system), but ${only}`,
  },
  onBackupWritten: {
    "zh-TW": (needed: string, temporary: string, headroom: string, only: string) =>
      `備份資料夾所在磁碟需要留有${needed}（${temporary}含留給系統的 ${headroom} GiB），${only}`,
    "en-US": (needed: string, temporary: string, headroom: string, only: string) =>
      `the disk that holds the backup folder needs to keep ${needed} free (${temporary}with ${headroom} GiB left for the system), but ${only}`,
  },
  refused: {
    "zh-TW": (parts: string, place: string, missing: string, written: boolean) =>
      `磁碟空間不足，無法安全更新資料庫：${written ? "寫好更新前的備份後重新確認，" : ""}${parts}。請在${place}所在磁碟再釋放約 ${missing} GiB 後再試。${written ? "剛才寫的備份已經刪除，" : ""}Work Intelligence 尚未修改資料庫，也沒有留下任何檔案。`,
    "en-US": (parts: string, place: string, missing: string, written: boolean) =>
      `There is not enough disk space to update the database safely: ${written ? "checked again after the pre-update backup was written, " : ""}${parts}. Free up about ${missing} GiB more on the disk that holds ${place}, then try again. ${written ? "The backup just written was deleted. " : ""}Work Intelligence has not changed the database and left no files behind.`,
  },
} satisfies Record<string, Written<never[]>>;

/** What needs the room, on the disk that lacks it. */
function shortfallParts(facts: SpaceShortfall, language: DisplayLanguage): string {
  const { copy, volume, neededBytes, headroomBytes, backupBytes, temporaryBytes, earlier } = facts;
  const needed = SPACE.needed[language](gibibytes(neededBytes));
  const headroom = gibibytes(headroomBytes);
  const only = SPACE.only[language](gibibytes(facts.freeBytes));
  // SQLite's temporary folder on this volume: index builds write there, outside the page cap (B32 round 5, MF-C).
  const temporary = temporaryBytes > 0 ? SPACE.temporaryHere[language](gibibytes(temporaryBytes)) : "";
  const compared = SPACE.compared[language](gibibytes(backupBytes));
  if (volume === "database") {
    const journalBytes = neededBytes - (copy === "kept" ? backupBytes : 0) - temporaryBytes - headroomBytes;
    const written =
      copy === "kept"
        ? SPACE.backupHere[language](gibibytes(backupBytes))
        : `${compared}${SPACE.comparedHere[language]()}`;
    const backup = backupBytes === 0 ? "" : written;
    return SPACE.onDatabase[language](needed, `${backup}${temporary}`, gibibytes(journalBytes), headroom, only);
  }
  if (volume === "temporary") {
    return SPACE.onTemporary[language](needed, facts.directory, gibibytes(temporaryBytes), headroom, only);
  }
  if (copy === "compared") {
    // Said only where it helps: with SQLite's temporary files here too, the room they need stays the same.
    const there = SPACE.earlierBackups[language](earlier.count, gibibytes(earlier.bytes), temporaryBytes === 0);
    return `${SPACE.onBackupCompared[language](compared, needed, temporary, headroom, only)}${there}`;
  }
  return SPACE[copy === "kept" ? "onBackupKept" : "onBackupWritten"][language](needed, temporary, headroom, only);
}

export function spaceShortfallText(facts: SpaceShortfall): LanguageText {
  const missing = gibibytes(facts.neededBytes - facts.freeBytes);
  return inEachLanguage((language) => {
    const place = VOLUME_NAME[facts.volume][language];
    const refused = SPACE.refused[language](shortfallParts(facts, language), place, missing, facts.copy === "none");
    return `${refused}${facts.leftoverJournal[language]}`;
  });
}

const LEFTOVER_JOURNAL: Written<[size: string]> = {
  "zh-TW": (size) =>
    `另外，資料庫旁的暫存檔（-wal）目前占用約 ${size} GiB：還有其他程式（例如 Agent 的 MCP）開著這個資料庫，SQLite 要等它們讀完才能清空；它們關閉後，下次更新前 Work Intelligence 會自動回收。`,
  "en-US": (size) =>
    ` The temporary file beside the database (-wal) also takes up about ${size} GiB now: other programs (such as an Agent's MCP) have this database open, and SQLite can empty it only once they finish reading. After they close, Work Intelligence reclaims it before the next update.`,
};

/** What a WAL that others still read takes up; nothing when there is none. */
export function leftoverJournalText(bytes: number): LanguageText {
  return inEachLanguage((language) => (bytes === 0 ? "" : LEFTOVER_JOURNAL[language](gibibytes(bytes))));
}

/** What a kept backup does for the next attempt, wherever a message says it was kept. */
const REUSED_NEXT_TIME: LanguageText = {
  "zh-TW": "資料庫沒有變動時，下次更新會沿用這一份，不會多留一份",
  "en-US": "if the database has not changed by the next update, that update uses it again and keeps no other copy",
};

/** What a message says instead when this attempt's backup was taken back (`withdrawn`). */
const EARLIER_BACKUPS_STAY: LanguageText = {
  "zh-TW": "先前的更新前備份都還在，這次沒有多留一份",
  "en-US": "the backups made before earlier updates are all still there, and no other copy was kept this time",
};

const FILLED = {
  volume: {
    "zh-TW": (temporary: string | undefined) =>
      `更新需要的空間比資料庫所在磁碟目前可用的多${temporary ? `（SQLite 的暫存資料夾 ${temporary} 也在這個磁碟上）` : ""}`,
    "en-US": (temporary: string | undefined) =>
      `the update needs more space than the disk that holds the database has free${temporary ? ` (SQLite's temporary folder ${temporary} is on this disk too)` : ""}`,
  },
  freeVolume: {
    "zh-TW": () => "請釋放資料庫所在磁碟的空間後再試。",
    "en-US": () => " Free up space on the disk that holds the database, then try again.",
  },
  folder: {
    "zh-TW": (name: VolumeName, directory: string) =>
      `${name === "temporary" ? "SQLite 的" : ""}${VOLUME_NAME[name]["zh-TW"]}（${directory}）`,
    "en-US": (name: VolumeName, directory: string) =>
      `${name === "temporary" ? "SQLite's temporary folder" : VOLUME_NAME[name]["en-US"]} (${directory})`,
  },
  oneOfDisks: {
    "zh-TW": (folders: readonly string[], free: string | undefined) =>
      `${folders.join("、")}所在的磁碟${free === undefined ? "" : `，現在可用 ${free} GiB`}`,
    "en-US": (folders: readonly string[], free: string | undefined) =>
      `the disk that holds ${folders.join(" and ")}${free === undefined ? "" : `, with ${free} GiB free now`}`,
  },
  disks: {
    "zh-TW": (listed: readonly string[]) =>
      `更新寫入的磁碟中有一個空間不夠，SQLite 不會指出是哪一個：${listed.join("；")}`,
    "en-US": (listed: readonly string[]) =>
      `one of the disks the update writes to has too little space, and SQLite does not say which: ${listed.join("; ")}`,
  },
  freeDisks: {
    "zh-TW": () => "請釋放其中空間不足的磁碟後再試。",
    "en-US": () => " Free up space on the one that is short of it, then try again.",
  },
  cancelled: {
    "zh-TW": () => "更新已整個取消，資料庫仍是更新前的版本，沒有任何變更。",
    "en-US": () =>
      "The whole update was cancelled: the database is still at the version from before it, with no change at all.",
  },
  backupKept: {
    "zh-TW": (size: string) =>
      `更新前的備份（約 ${size} GiB）已保留；${REUSED_NEXT_TIME["zh-TW"]}；比對時會暫時多用約 ${size} GiB。`,
    "en-US": (size: string) =>
      ` The pre-update backup (about ${size} GiB) was kept; ${REUSED_NEXT_TIME["en-US"]}, though comparing it takes about ${size} GiB more for a while.`,
  },
  backupWithdrawn: {
    "zh-TW": () => `${EARLIER_BACKUPS_STAY["zh-TW"]}。`,
    "en-US": () => ` As for backups, ${EARLIER_BACKUPS_STAY["en-US"]}.`,
  },
  unconfirmed: {
    "zh-TW": (size: string | undefined) =>
      `更新已取消，但無法確認資料庫仍是更新前的版本${size ? `；更新前的備份（約 ${size} GiB）已保留` : ""}。資料庫旁若留下沒有完成的變更，下一次開啟會停下說明；請在桌面 App 按「撤銷沒有完成的變更」，或從備份還原。`,
    "en-US": (size: string | undefined) =>
      `The update was cancelled, but it could not be confirmed that the database is still at the version from before it${size ? `; the pre-update backup (about ${size} GiB) was kept` : ""}. If an unfinished change is left beside the database, the next open stops and says so; choose "Undo the unfinished change" in the desktop App, or restore from a backup.`,
  },
  returned: {
    "zh-TW": (size: string) => `更新暫時占用的空間已歸還：清空了更新過程的暫存（約 ${size} GiB）。`,
    "en-US": (size: string) =>
      ` The space the update used for a while was given back: its temporary files (about ${size} GiB) were emptied.`,
  },
  held: {
    "zh-TW": (size: string) =>
      `更新過程的暫存（約 ${size} GiB，資料庫旁的 -wal 檔）還沒有歸還：還有其他程式（例如 Agent 的 MCP）正在讀這個資料庫，SQLite 要等它讀完才能清空；它關閉後，下次更新前 Work Intelligence 會自動回收。`,
    "en-US": (size: string) =>
      ` The update's temporary files (about ${size} GiB, the -wal file beside the database) were not given back yet: another program (such as an Agent's MCP) is reading this database, and SQLite can empty them only once it finishes. After it closes, Work Intelligence reclaims them before the next update.`,
  },
  failed: {
    "zh-TW": (short: string, rest: string) => `磁碟空間不足，資料庫更新沒有完成：${short}。${rest}`,
    "en-US": (short: string, rest: string) =>
      `There was not enough disk space, so the database update was not completed: ${short}. ${rest}`,
  },
} satisfies Record<string, Written<never[]>>;

/**
 * Which disk an upgrade filled, as far as it can be told (B32 round 6, S-i). SQLITE_FULL is the same for the page cap,
 * the database's disk, the backup and SQLite's temporary files. With every folder on the database's disk that is the
 * one; otherwise each disk the upgrade writes to is named with its folder and what it has free now.
 */
function filledVolume(volumes: readonly UpgradeVolume[], language: DisplayLanguage): { short: string; free: string } {
  if (volumes.length <= 1) {
    const temporary = volumes[0]?.folders.find((folder) => folder.name === "temporary");
    return { short: FILLED.volume[language](temporary?.directory), free: FILLED.freeVolume[language]() };
  }
  const listed = volumes.map(({ folders, freeBytes }) =>
    FILLED.oneOfDisks[language](
      folders.map(({ name, directory }) => FILLED.folder[language](name, directory)),
      freeBytes === undefined ? undefined : gibibytes(freeBytes),
    ),
  );
  return { short: FILLED.disks[language](listed), free: FILLED.freeDisks[language]() };
}

/** `journal`: the bytes the attempt left beside the file, and whether they could be emptied. */
export function diskFilledText(
  volumes: readonly UpgradeVolume[],
  { unchanged, backupBytes, withdrawn }: UpgradeOutcome,
  journal: { bytes: number; emptied: boolean },
): LanguageText {
  const backupSize = backupBytes === undefined ? undefined : gibibytes(backupBytes);
  return inEachLanguage((language) => {
    const { short, free } = filledVolume(volumes, language);
    const withdrawnNote = withdrawn ? FILLED.backupWithdrawn[language]() : "";
    const backup = backupSize ? FILLED.backupKept[language](backupSize) : withdrawnNote;
    const state = unchanged ? `${FILLED.cancelled[language]()}${backup}` : FILLED.unconfirmed[language](backupSize);
    const journalNote =
      journal.bytes > 0 ? FILLED[journal.emptied ? "returned" : "held"][language](gibibytes(journal.bytes)) : "";
    return FILLED.failed[language](short, `${state}${journalNote}${free}`);
  });
}

const NOT_COMMITTED = {
  diskError: {
    "zh-TW":
      "讀寫資料庫或 SQLite 的暫存檔時磁碟回報錯誤，更新 Work Intelligence 無法解決：請確認資料庫所在的磁碟與 SQLite 的暫存資料夾正常、可以寫入，檔案沒有被其他程式（例如防毒軟體）鎖住，再開啟一次",
    "en-US":
      "The disk reported an error while the database or SQLite's temporary files were read or written, which updating Work Intelligence cannot fix: make sure the disk that holds the database and SQLite's temporary folder work and can be written to, and that no other program (such as antivirus software) has the file locked, then open it again",
  },
  update: { "zh-TW": "請更新 Work Intelligence。", "en-US": "Update Work Intelligence." },
  restoreOrUpdate: {
    "zh-TW": "請從備份還原或更新 Work Intelligence。",
    "en-US": "Restore from a backup or update Work Intelligence.",
  },
} satisfies Record<string, LanguageText>;

const NOT_COMMITTED_WITH = {
  missingParents: {
    "zh-TW": (missing: string) =>
      `有紀錄指向已經不存在的資料，這一版還不能自動處理：${missing}。原本使用的版本仍可開啟這個資料庫。`,
    "en-US": (missing: string) =>
      `Some records refer to data that no longer exists, which this version cannot handle by itself yet: ${missing}. The version you used before can still open this database.`,
  },
  unfinishedChange: {
    "zh-TW": (disk: string) =>
      `${disk}；資料庫旁若留下沒有完成的變更，下一次開啟會停下說明，請在桌面 App 按「撤銷沒有完成的變更」，或從備份還原。`,
    "en-US": (disk: string) =>
      `${disk}. If an unfinished change is left beside the database, the next open stops and says so; choose "Undo the unfinished change" in the desktop App, or restore from a backup.`,
  },
  cancelled: {
    "zh-TW": (backup: string, advice: string) =>
      `Work Intelligence 無法安全完成資料庫升級；升級已整個取消，資料庫仍是更新前的版本，沒有任何變更${backup && `（${backup}）`}。${advice}`,
    "en-US": (backup: string, advice: string) =>
      `Work Intelligence could not complete the database upgrade safely. The whole upgrade was cancelled: the database is still at the version from before it, with no change at all${backup && ` (${backup})`}. ${advice}`,
  },
  unconfirmed: {
    "zh-TW": (backupKept: boolean, advice: string) =>
      `Work Intelligence 無法安全完成資料庫升級，也無法確認資料庫仍是更新前的版本${backupKept ? "；更新前的備份已保留" : ""}。${advice}`,
    "en-US": (backupKept: boolean, advice: string) =>
      `Work Intelligence could not complete the database upgrade safely, and could not confirm that the database is still at the version from before it${backupKept ? "; the pre-update backup was kept" : ""}. ${advice}`,
  },
  backupKept: {
    "zh-TW": () => `更新前的備份已保留；${REUSED_NEXT_TIME["zh-TW"]}`,
    "en-US": () => `the pre-update backup was kept; ${REUSED_NEXT_TIME["en-US"]}`,
  },
} satisfies Record<string, Written<never[]>>;

const FULL_STOP: LanguageText = { "zh-TW": "。", "en-US": "." };

/** `diskError`: the disk answered with an error. `missingParents`: the rows whose parent is gone, when that stopped it. */
export function notCommittedText(
  { unchanged, backupBytes, withdrawn }: UpgradeOutcome,
  diskError: boolean,
  missingParents: LanguageText | undefined,
): LanguageText {
  const kept = backupBytes !== undefined;
  return inEachLanguage((language) => {
    const disk = NOT_COMMITTED.diskError[language];
    if (!unchanged) {
      const advice = diskError
        ? NOT_COMMITTED_WITH.unfinishedChange[language](disk)
        : NOT_COMMITTED.restoreOrUpdate[language];
      return NOT_COMMITTED_WITH.unconfirmed[language](kept, advice);
    }
    const missing = missingParents
      ? NOT_COMMITTED_WITH.missingParents[language](missingParents[language])
      : NOT_COMMITTED.update[language];
    const withdrawnNote = withdrawn ? EARLIER_BACKUPS_STAY[language] : "";
    const backup = kept ? NOT_COMMITTED_WITH.backupKept[language]() : withdrawnNote;
    return NOT_COMMITTED_WITH.cancelled[language](backup, diskError ? `${disk}${FULL_STOP[language]}` : missing);
  });
}
