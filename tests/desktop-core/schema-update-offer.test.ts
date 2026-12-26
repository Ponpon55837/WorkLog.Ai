import { describe, expect, it } from "vitest";
import { createActions, type ActionHost } from "../../apps/desktop/src/renderer/repair/actions.js";
import { databaseTone } from "../../apps/desktop/src/renderer/repair/badge.js";
import { migrationOffer, retryIsPrimary, workingText } from "../../apps/desktop/src/renderer/repair/view-model.js";
import {
  allowMigrationFor,
  buildRepairState,
  buildStorageRiskView,
  databaseStatusFor,
  setupMessages,
  shellMessages,
  type RepairActionResult,
  type RepairApi,
  type RepairStateInputs,
  type StorageRisk,
} from "../../packages/desktop-core/src/index.js";
import { errorMessageFor } from "../../packages/desktop-core/src/shell/i18n.js";

const base: RepairStateInputs = {
  platform: "linux",
  homeDirectory: "/synthetic/home",
  locale: "en",
  owner: "NEEDS_REPAIR",
  backend: "stopped",
  databasePath: "/synthetic/home/.work-intelligence/data/work-intelligence.sqlite",
  databaseStatus: "needs-migration",
  candidates: [],
  recentErrors: [],
  lastBackup: { status: "none" },
  retryOperationId: "00000000-0000-4000-8000-000000000000",
  busy: false,
};

function action(inputs: RepairStateInputs, id: string) {
  return buildRepairState(inputs).actions.find((entry) => entry.id === id);
}

function ownRisk(risk: StorageRisk) {
  return buildStorageRiskView({ risk, locale: "en", chosenByUser: true, needsMigration: true });
}

describe("the database status after an upgrade", () => {
  it.each([
    ["SCHEMA_UPDATE_NOT_APPROVED", "needs-migration"],
    ["SCHEMA_TOO_NEW", "unsupported-schema"],
    ["SCHEMA_SOMETHING_ELSE", "unsupported-schema"],
  ])("maps %s to %s", (code, expected) => {
    expect(databaseStatusFor(false, { code, upgrade: { database: "unchanged", backup: "none" } })).toBe(expected);
  });

  it("is ok once the backend runs, whatever the last error was", () => {
    expect(databaseStatusFor(true, { code: "SCHEMA_MIGRATION_BLOCKED" })).toBe("ok");
  });

  it("is labelled 需要更新資料庫 / Needs update, while a newer schema stays 版本不支援 / Unsupported version", () => {
    expect(shellMessages("zh-TW").databaseStatuses["needs-migration"]).toBe("需要更新資料庫");
    expect(shellMessages("en").databaseStatuses["needs-migration"]).toBe("Needs update");
    expect(shellMessages("zh-TW").databaseStatuses["unsupported-schema"]).toBe("版本不支援");
    expect(shellMessages("en").databaseStatuses["unsupported-schema"]).toBe("Unsupported version");
    expect(databaseTone("needs-migration")).toBe("attention");
  });

  it("names the button and says the backup comes first, in both languages", () => {
    expect(shellMessages("zh-TW").actionApproveMigration).toBe("先備份再更新資料庫");
    expect(shellMessages("zh-TW").repairOwnMigrationNote).toBe("資料庫需要更新才能在這個版本使用，更新前會自動備份。");
    expect(shellMessages("zh-TW").actionCopyAndMigrate).toBe("複製到本機資料夾後更新");
    expect(shellMessages("en").actionApproveMigration).toBe("Back up and update database");
  });
});

describe("the text of a stopped update", () => {
  const zh = shellMessages("zh-TW");
  const en = shellMessages("en");

  it("titles a failed update by what became of the database, and offers the update only when it is unchanged", () => {
    const unchanged = errorMessageFor(zh, {
      code: "SCHEMA_MIGRATION_BLOCKED",
      upgrade: { database: "unchanged", backup: "none" },
    });
    expect(unchanged).toMatchObject({ title: "資料庫更新失敗，已整個取消", offer: "update" });
    expect(unchanged.hint).toContain("你的資料沒有被改動");
    expect(unchanged.hint).toContain("先備份再更新資料庫");

    const upgraded = errorMessageFor(en, {
      code: "SCHEMA_MIGRATION_BLOCKED",
      upgrade: { database: "upgraded", backup: "kept" },
    });
    expect(upgraded).toMatchObject({
      title: "The database has the new version, but the last step did not finish",
      offer: "retry",
    });
    expect(upgraded.hint).toContain("stays in the backups folder");
    expect(upgraded.hint).toContain("Retry start");
    expect(upgraded.hint).not.toContain("not changed");
  });

  it("says a kept backup is used again by the next update, in both languages (#676)", () => {
    const failure = { code: "DB_DISK_FULL", upgrade: { database: "unchanged", backup: "kept" } } as const;
    expect(errorMessageFor(zh, failure).hint).toContain("同樣的資料再更新時會沿用這一份，不會多留一份");
    expect(errorMessageFor(zh, failure).hint).toContain("更新前會先寫一份備份");
    expect(errorMessageFor(en, failure).hint).toContain(
      "An update of the same data uses it again and keeps no extra one",
    );
    expect(errorMessageFor(en, failure).hint).toContain("The update first writes a backup");
  });

  it("reads a code without facts as unconfirmed", () => {
    const message = errorMessageFor(zh, "DB_DISK_FULL");
    expect(message).toMatchObject({ title: "磁碟空間不夠，無法確認資料庫更新是否已還原", offer: "retry" });
    expect(message.hint).not.toContain("沒有被改動");
  });

  it("offers the update after a lock the upgrade waited for in vain, but not after a plain busy read (#677 M2)", () => {
    const stopped = errorMessageFor(zh, { code: "DB_BUSY", upgrade: { database: "unchanged", backup: "none" } });
    expect(stopped).toMatchObject({ title: "另一個程式鎖住了資料庫，更新已整個取消", offer: "update" });
    expect(stopped.hint).toContain(zh.upgradeStop.reasons.DB_BUSY);
    expect(stopped.hint).not.toContain("自動再試");
    expect(databaseStatusFor(false, { code: "DB_BUSY", upgrade: { database: "unchanged", backup: "none" } })).toBe(
      "needs-migration",
    );
    expect(errorMessageFor(zh, "DB_BUSY")).toEqual({ ...zh.errors.DB_BUSY, offer: "none" });
    expect(databaseStatusFor(false, { code: "DB_BUSY" })).toBe("busy");
  });

  it("names the update button the card shows: the copy one, or none (#677 L7)", () => {
    const failure = { code: "SCHEMA_UPDATE_NOT_APPROVED", upgrade: { database: "unchanged", backup: "none" } } as const;
    expect(errorMessageFor(zh, failure, "copy").hint).toContain(zh.actionCopyAndMigrate);
    expect(errorMessageFor(zh, failure, "copy").hint).not.toContain(zh.actionApproveMigration);
    expect(errorMessageFor(en, failure, null).hint).not.toContain(en.actionApproveMigration);
    expect(errorMessageFor(en, failure).hint).toContain(en.actionApproveMigration);
  });

  it("offers nothing for times this version cannot read, and keeps the plain title", () => {
    const message = errorMessageFor(en, {
      code: "SCHEMA_TIMES_UNREADABLE",
      upgrade: { database: "unchanged", backup: "none" },
    });
    expect(message).toMatchObject({ title: en.errors.SCHEMA_TIMES_UNREADABLE.title, offer: "none" });
    expect(message.hint).not.toContain("Back up and update database");
  });
});

describe("the approve-migration action", () => {
  it("is offered and enabled for the App's own database that needs an update", () => {
    expect(action(base, "approve-migration")).toEqual({ id: "approve-migration", enabled: true });
  });

  it("is disabled while another action runs", () => {
    expect(action({ ...base, busy: true }, "approve-migration")).toEqual({ id: "approve-migration", enabled: false });
  });

  it.each(["ok", "unsupported-schema", "missing", "unknown"] as const)("is not offered for status %s", (status) => {
    expect(action({ ...base, databaseStatus: status }, "approve-migration")).toBeUndefined();
  });

  it("is not offered without a database in the settings", () => {
    expect(action({ ...base, databasePath: null }, "approve-migration")).toBeUndefined();
  });

  it("keeps 重試啟動 in the list, but the page makes it secondary while the update waits", () => {
    const state = buildRepairState(base);
    expect(state.actions.map((entry) => entry.id)).toContain("retry-start");
    expect(retryIsPrimary(state)).toBe(false);
    expect(retryIsPrimary(buildRepairState({ ...base, databaseStatus: "missing" }))).toBe(true);
    expect(migrationOffer(state)).toBe("approve");
  });
});

describe("storage that refuses an update (DT-08)", () => {
  it.each(["cloud-sync", "removable", "hard-link"] as const)(
    "%s: no in-place update; the copy to a local folder is the offer",
    (risk) => {
      const inputs = { ...base, databaseStorageRisk: ownRisk(risk), databaseMigrationBlocked: true };
      const state = buildRepairState(inputs);
      expect(action(inputs, "approve-migration")).toBeUndefined();
      expect(state.database.storageRisk).toMatchObject({ risk, canCopyToLocal: true });
      expect(state.database.storageRisk?.migrationNote).toBeDefined();
      expect(migrationOffer(state)).toBe("copy");
      expect(allowMigrationFor(true, risk)).toBe(false);
    },
  );

  it("unknown storage never blocks the update: the button stays, with the soft note", () => {
    const inputs = { ...base, databaseStorageRisk: ownRisk("unknown"), databaseMigrationBlocked: false };
    const state = buildRepairState(inputs);
    expect(action(inputs, "approve-migration")?.enabled).toBe(true);
    expect(state.database.storageRisk?.canCopyToLocal).toBe(false);
    expect(migrationOffer(state)).toBe("approve");
    expect(allowMigrationFor(true, "unknown")).toBe(true);
  });

  it("offers nothing when the database does not need an update", () => {
    const state = buildRepairState({ ...base, databaseStatus: "ok", owner: "MANAGED", backend: "running" });
    expect(migrationOffer(state)).toBeNull();
  });
});

describe("the App window while the update runs (G1)", () => {
  function host(locale: "en" | "zh-TW") {
    const said: string[] = [];
    let finish: (result: RepairActionResult) => void = () => undefined;
    const pending = new Promise<RepairActionResult>((resolve) => (finish = resolve));
    const api = {
      approveMigration: () => pending,
      confirmDatabase: () => pending,
      copyToLocal: () => pending,
    } as unknown as RepairApi;
    let working = false;
    const actionHost: ActionHost = {
      api,
      current: () => buildRepairState({ ...base, locale }),
      isWorking: () => working,
      setWorking: (value) => (working = value),
      say: (text) => said.push(text),
      rerender: () => undefined,
      refresh: async () => undefined,
      riskTicked: new Set(),
      returnFocus: () => undefined,
    };
    return { said, finish, actions: createActions(actionHost) };
  }

  it.each(["en", "zh-TW"] as const)(
    "says an update is in progress, may take minutes and what quitting does, until it ends (%s)",
    async (locale) => {
      const messages = shellMessages(locale);
      const approve = host(locale);
      const approving = approve.actions.perform("approve-migration");
      await Promise.resolve();
      expect(approve.said.at(-1)).toBe(messages.migrationWorking);
      approve.finish({ ok: false, reason: "failed", errorCode: "REPAIR_REQUIRED" });
      await approving;
      expect(approve.said.at(-1)).not.toBe(messages.migrationWorking);

      const choose = host(locale);
      const choosing = choose.actions.confirm("candidate", true, false);
      await Promise.resolve();
      expect(choose.said.at(-1)).toBe(messages.migrationWorking);
      choose.finish({ ok: true } as RepairActionResult);
      await choosing;
      expect(choose.said.at(-1)).toBe(messages.databaseChangedDone);
    },
  );

  it.each(["en", "zh-TW"] as const)(
    "says the same while a copy to a local folder is updated after it, and only the copy text otherwise (S-3, %s)",
    async (locale) => {
      const messages = shellMessages(locale);
      const copying = setupMessages(locale).copyWorking;
      const migrating = host(locale);
      const copied = migrating.actions.copyToLocal("candidate", true);
      await Promise.resolve();
      expect(migrating.said.at(-1)).toBe(`${copying} ${messages.migrationWorking}`);
      migrating.finish({ ok: true } as RepairActionResult);
      await copied;

      const plain = host(locale);
      const plainCopy = plain.actions.copyToLocal("candidate");
      await Promise.resolve();
      expect(plain.said.at(-1)).toBe(copying);
      plain.finish({ ok: true } as RepairActionResult);
      await plainCopy;
    },
  );

  it.each(["en", "zh-TW"] as const)("first-run setup with the update ticked says it too (S-3, %s)", (locale) => {
    const messages = shellMessages(locale);
    const starting = setupMessages(locale).setupStarting;
    expect(workingText(messages, { starting }, true)).toBe(messages.migrationWorking);
    expect(workingText(messages, { starting }, false)).toBe(starting);
  });

  it("names the length and the quit in both languages", () => {
    expect(shellMessages("zh-TW").migrationWorking).toContain("幾分鐘");
    expect(shellMessages("zh-TW").migrationWorking).toContain("存入之前結束 App，資料庫維持更新前的版本");
    expect(shellMessages("zh-TW").migrationWorking).toContain("存入之後結束 App，資料庫保留新版本");
    expect(shellMessages("zh-TW").migrationWorking).not.toContain("中止更新");
    expect(shellMessages("en").migrationWorking).toContain("several minutes");
    expect(shellMessages("en").migrationWorking).toContain(
      "if you quit before it is saved, the database stays at the version from before the update",
    );
    expect(shellMessages("en").migrationWorking).toContain("if you quit after it is saved, the new version is kept");
    expect(shellMessages("en").migrationWorking).not.toContain("stops the update");
  });
});
