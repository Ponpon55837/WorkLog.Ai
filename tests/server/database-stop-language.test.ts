// A stop of the database is written in both languages where it happens, and the command says the one it was asked in.
// The zh-TW sentences here are what the commands printed before they had an English one.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import {
  maintainDatabase,
  PROJECTIONS,
  rebuildProjections,
  redactDatabase,
  repairStoredTimes,
  WorkIntelligenceStore,
} from "../../packages/storage/src/index.js";
import { runDatabaseCli } from "../../apps/server/src/cli-core.js";
import type { DisplayLanguage } from "../../scripts/entry/display-language.mjs";

const CHINESE = /[\p{Script=Han}，。：；！？（）「」、]/u;
const temporaryRoots: string[] = [];

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

type Database = "none" | "not one" | "of another program" | "newer" | "current";

function databaseThatIs(database: Database): string {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "wi-stop-language-")));
  temporaryRoots.push(root);
  const path = join(root, "a.sqlite");
  if (database === "not one") writeFileSync(path, "not a database, only text ".repeat(100));
  if (database === "of another program") {
    const other = new DatabaseSync(path);
    other.exec("CREATE TABLE boats (id TEXT)");
    other.close();
  }
  if (database === "newer" || database === "current") {
    new WorkIntelligenceStore(path, { backup: { directory: join(root, "backups") } }).close();
  }
  if (database === "newer") {
    const later = new DatabaseSync(path);
    later.exec(
      "INSERT INTO schema_migrations (version, name, applied_at) VALUES (9999, 'later', '2030-01-01T00:00:00.000Z')",
    );
    later.close();
  }
  return path;
}

async function answer(argv: string[], databasePath: string, language: DisplayLanguage): Promise<string> {
  const root = join(databasePath, "..");
  const backup = { directory: join(root, "backups") };
  mkdirSync(backup.directory, { recursive: true });
  const lines: string[] = [];
  const code = await runDatabaseCli(argv, {
    language,
    withStore: (task) => {
      const store = new WorkIntelligenceStore(databasePath, { backup });
      try {
        return task(store);
      } finally {
        store.close();
      }
    },
    backupLocation: { databasePath, backup },
    runMaintenance: () => maintainDatabase({ databasePath, backup }),
    runRedaction: (apply, privateBlocks) => redactDatabase({ databasePath, backup, apply, privateBlocks }),
    runProjectionRebuild: (name) => rebuildProjections({ databasePath, projections: PROJECTIONS, name }),
    runStoredTimeRepair: (readings) => repairStoredTimes({ databasePath, backup, readings }),
    invocationDirectory: root,
    standalone: false,
    log: (message) => lines.push(message),
    error: (message) => lines.push(message),
  });
  expect(code, lines.join("\n")).toBe(1);
  return lines.join("\n");
}

const STOPS: [argv: string[], database: Database, chinese: string, english: string][] = [
  [
    ["maintain"],
    "none",
    "找不到已建立的資料庫；請先執行 pnpm start 建立資料庫，再執行維護。",
    "No database was found. Run pnpm start",
  ],
  [
    ["maintain"],
    "not one",
    "無法讀取這個檔案；它不是 Work Intelligence 資料庫或已損壞。維護程序沒有變更檔案。",
    "Maintenance did not change it.",
  ],
  [
    ["maintain"],
    "of another program",
    "指定檔案不是 Work Intelligence 資料庫；維護程序沒有變更檔案。",
    "The file is not a Work Intelligence database. Maintenance",
  ],
  [
    ["maintain"],
    "newer",
    "請更新 Work Intelligence 後再開啟資料庫。",
    "The database's schema version 9999 is newer than version",
  ],
  [
    ["redact"],
    "none",
    "找不到已建立的資料庫；敏感資料整理沒有執行。",
    "No database was found. The cleanup of sensitive data did not run.",
  ],
  [
    ["redact"],
    "not one",
    "無法讀取這個檔案；它不是 Work Intelligence 資料庫或已損壞。敏感資料整理沒有執行。",
    "The cleanup of sensitive data did not run.",
  ],
  [
    ["redact"],
    "of another program",
    "指定檔案不是 Work Intelligence 資料庫。",
    "The file is not a Work Intelligence database.",
  ],
  [
    ["projections", "rebuild"],
    "none",
    "找不到已建立的資料庫；沒有重建任何投影。",
    "No database was found. No projection was rebuilt.",
  ],
  [
    ["projections", "rebuild", "boats"],
    "current",
    "沒有名為「boats」的投影；可用的有：",
    'There is no projection named "boats". Available: ',
  ],
  [
    ["repair-instants", "--read=a", "--as=2026-01-31T09:30:00+08:00"],
    "none",
    "找不到已建立的資料庫。",
    "No database was found.",
  ],
];

describe("a stop of the database, by language", () => {
  it.each(STOPS)("%j on a database that is %j", { timeout: 60_000 }, async (argv, database, chinese, english) => {
    const path = databaseThatIs(database);
    expect(await answer(argv, path, "zh-TW")).toContain(chinese);
    const answered = await answer(argv, path, "en-US");
    expect(answered).toContain(english);
    expect(answered).not.toMatch(CHINESE);
  });

  it("answers two commands of different language at the same time, each in its own", async () => {
    const path = databaseThatIs("none");
    const [first, second, third] = await Promise.all([
      answer(["redact"], path, "en-US"),
      answer(["redact"], path, "zh-TW"),
      answer(["redact"], path, "en-US"),
    ]);
    expect(second).toContain("敏感資料整理沒有執行。");
    expect([first, third].filter((text) => CHINESE.test(text))).toEqual([]);
  });
});
