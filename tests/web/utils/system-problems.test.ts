import { describe, expect, it } from "vitest";
import type { SystemStatus } from "../../../packages/core/src/index.js";
import { systemProblems } from "../../../apps/web/src/utils/system-health";
import { t } from "../../../apps/web/src/i18n";

const healthy = {
  database: { state: "ok", bytes: 10, schemaVersion: 1 },
  sqlite: { version: "3.51.0", walResetFixed: true },
  backups: { available: true, latestAutomatic: {}, count: 1, totalBytes: 1 },
  maintenance: null,
  userService: { state: "running", enabled: true },
  mcp: { restartRequired: false, monitoringAvailable: true, activeProcesses: 1 },
  agents: {
    codex: { mcpRegistered: "registered", canonicalSkill: "current", legacySkill: "current", hook: "installed" },
    claudeCode: { mcpRegistered: "registered", skill: "current", hook: "installed" },
  },
} as unknown as SystemStatus;

/** The healthy reading with some parts replaced. */
const reading = (parts: Record<string, unknown>) => ({ ...healthy, ...parts }) as unknown as SystemStatus;
const keys = (status: SystemStatus, firstDay?: boolean) => systemProblems(status, firstDay).map(({ key }) => key);

describe("systemProblems", () => {
  it("finds nothing in a healthy reading", () => {
    expect(keys(healthy)).toEqual([]);
  });

  it("names the database, the backups and the upkeep that need someone", () => {
    const status = reading({
      database: { state: "unhealthy", bytes: 10, schemaVersion: 1, reclaimSuggested: true },
      sqlite: { version: "3.40.0", walResetFixed: false },
      backups: { available: false, latestAutomatic: null },
      maintenance: { status: "failed" },
    });
    expect(keys(status)).toEqual(["sqlite", "database", "backups", "maintenance", "reclaim"]);
    expect(keys(reading({ database: { state: "ok", bytes: null, schemaVersion: 1 } }))).toEqual([
      "database-unreadable",
    ]);
  });

  it("names the search ranking when that is all the SQLite version affects, and adds it to a graver problem", () => {
    const sqlite = (walResetFixed: boolean) =>
      systemProblems(reading({ sqlite: { version: "3.53.4", walResetFixed, searchRankingDrifts: true } }));
    const ranking = t("systemStatus.sqliteRankingBody", { version: "3.53.4" });
    expect(sqlite(true)).toEqual([{ key: "sqlite", text: t("systemStatus.sqliteRankingTitle"), detail: ranking }]);
    expect(sqlite(false)).toMatchObject([{ key: "sqlite", text: t("systemStatus.sqliteWalResetTitle") }]);
    expect(sqlite(false)[0]?.detail).toContain(ranking);
  });

  it("excuses a missing automatic backup only on the first day", () => {
    const status = reading({ backups: { available: true, latestAutomatic: null } });
    expect(keys(status)).toEqual(["backups"]);
    expect(keys(status, true)).toEqual([]);
  });

  it("explains a storage risk, and why the move is held back", () => {
    const risk = (storageRisk: unknown) =>
      reading({ desktop: { storageRisk, managed: true, loginItem: { supported: false } } });
    expect(systemProblems(risk({ risk: "unknown" }))).toMatchObject([{ key: "storage" }]);
    const [network] = systemProblems(risk({ risk: "network", migrationBlocked: true }));
    const [linked] = systemProblems(risk({ risk: "hard-link", migrationBlocked: false }));
    expect(network?.detail).not.toBe(linked?.detail);
    expect(network?.fold).toBe("files");
  });

  it("asks for a reconnect, then for a check, before reading the connection state", () => {
    const mcp = (parts: Record<string, unknown>) => systemProblems(reading({ mcp: { ...healthy.mcp, ...parts } }));
    expect(mcp({ restartRequired: true, message: "rebuilt" })).toMatchObject([{ detail: "rebuilt" }]);
    expect(mcp({ restartRequired: true })).toHaveLength(1);
    expect(mcp({ monitoringAvailable: false, message: "no lease" })).toMatchObject([{ detail: "no lease" }]);
    expect(mcp({ monitoringAvailable: false })).toHaveLength(1);
    expect(mcp({ activeProcesses: 0, agentObservedWithoutLease: true })).toMatchObject([{ key: "mcp" }]);
    expect(mcp({ activeProcesses: 0 })).toEqual([]);
  });

  it("reports autostart, a leftover service and Agent parts that are not in place", () => {
    const status = reading({
      desktop: { managed: false, legacyService: true },
      userService: { state: "stopped", enabled: true },
      agents: { ...healthy.agents, claudeCode: { mcpRegistered: "missing", skill: "current", hook: "installed" } },
    });
    expect(systemProblems(status).map(({ key, link }) => [key, link])).toEqual([
      ["autostart", undefined],
      ["legacy-service", undefined],
      ["agents", "agents"],
    ]);
  });
});
