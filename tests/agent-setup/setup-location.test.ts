import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, sep } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  applyAgentSetupPlan,
  applyAgentSetupTransaction,
  createAgentSetupPlan,
  inspectMovedAgents,
  keptUnits,
  recoverAgentSetupJournal,
  undoAgentSetupOperation,
  type AgentSetupPlanOptions,
} from "@work-intelligence/agent-setup";
import { writtenUnits } from "./conflicts.js";
import { createFixture, readJson, removeFixtures, writeJson, type SetupFixture } from "./fixture.js";

afterEach(removeFixtures);

const servers = (path: string): string[] =>
  existsSync(path) ? Object.keys((readJson(path).mcpServers ?? {}) as Record<string, unknown>) : [];
const hasOurs = (path: string): boolean => servers(path).includes("work-intelligence");
const codexHasOurs = (folder: string): boolean => {
  const path = join(folder, "config.toml");
  return existsSync(path) && readFileSync(path, "utf8").includes("mcp_servers.work-intelligence");
};

function folders(): { fixture: SetupFixture; custom: string; moved: AgentSetupPlanOptions } {
  const fixture = createFixture();
  const custom = join(fixture.temporaryRoot, "custom");
  return { fixture, custom, moved: { ...fixture.options, claudeConfigDirectory: custom } };
}

const apply = (options: AgentSetupPlanOptions, mode: "install" | "uninstall" = "install"): void => {
  expect(applyAgentSetupPlan(createAgentSetupPlan(options, mode)).applied).toBe(true);
};
const commit = (fixture: SetupFixture, options: AgentSetupPlanOptions, mode: "install" | "uninstall" = "install") =>
  applyAgentSetupTransaction(createAgentSetupPlan(options, mode), { journalPath: fixture.paths.journal });
const undo = (fixture: SetupFixture) =>
  undoAgentSetupOperation(fixture.paths.journal, { homeDirectory: fixture.options.homeDirectory });

describe("one location per Agent", () => {
  // M1: an earlier release wrote Claude Code in the default folder; CLAUDE_CONFIG_DIR now names another one.
  it("holds back only the Agent whose folder moved, and names both places", () => {
    const { fixture, custom, moved } = folders();
    apply(fixture.options);
    writeFileSync(fixture.paths.codexConfig, 'model = "again"\n');

    const again = createAgentSetupPlan(moved);

    expect(again.conflicts).toEqual([]);
    expect(keptUnits(again).map((unit) => unit.id)).toEqual(["claudeSkill", "claude-code"]);
    expect(writtenUnits(again)).toEqual(["codex"]);
    const sentence = inspectMovedAgents(moved)["claude-code"]!;
    expect(sentence).toContain(`~${sep}.claude`);
    expect(sentence).toContain(custom);
    expect(keptUnits(again).flatMap((unit) => unit.conflicts)).toEqual([sentence, sentence]);
    expect(applyAgentSetupPlan(again).applied).toBe(true);
    expect(hasOurs(join(custom, ".claude.json"))).toBe(false);
    expect(readJson(fixture.paths.manifest)).not.toHaveProperty("claudeMcpPath");
    expect(readJson(fixture.paths.manifest).claudeConfigDirectory).toBe(join(fixture.options.homeDirectory, ".claude"));
  });

  it("holds back only Codex when CODEX_HOME moved", () => {
    const fixture = createFixture();
    apply(fixture.options);
    const codexHomeDirectory = join(fixture.temporaryRoot, "cx");

    const plan = createAgentSetupPlan({ ...fixture.options, codexHomeDirectory });

    expect(plan.conflicts).toEqual([]);
    expect(keptUnits(plan).map((unit) => unit.id)).toEqual(["codexSkill", "codexLegacySkill", "codex"]);
    expect(applyAgentSetupPlan(plan).applied).toBe(true);
    expect(codexHasOurs(codexHomeDirectory)).toBe(false);
    expect(codexHasOurs(join(fixture.options.homeDirectory, ".codex"))).toBe(true);
  });

  // The App opened from the desktop cannot see a variable set in a shell, so the sentence must not send them to remove.
  it.each([
    ["claude-code", "claudeConfigDirectory", "Claude Code", `~${sep}.claude`],
    ["codex", "codexHomeDirectory", "Codex", `~${sep}.codex`],
  ] as const)(
    "says what was seen, and asks to remove %s only once it is known to have moved",
    (id, key, name, from) => {
      const fixture = createFixture();
      apply(fixture.options);
      const to = join(fixture.temporaryRoot, "elsewhere");

      expect(inspectMovedAgents({ ...fixture.options, [key]: to })[id]).toBe(
        `上次設定 ${name} 時寫在 ${from}，這裡看到的是 ${to}，所以這次不寫入。如果 ${name} 仍使用 ${from}，不用處理；` +
          `確定已改用 ${to} 時，才按「移除 Agent 設定」（或執行 pnpm setup:agents --uninstall），再按一次預覽。`,
      );
    },
  );

  it("removes from the recorded places whatever the variables say", () => {
    const { fixture, custom, moved } = folders();
    apply(moved);
    apply({ ...fixture.options, codexHomeDirectory: join(fixture.temporaryRoot, "cx") }, "uninstall");
    expect(hasOurs(join(custom, ".claude.json"))).toBe(false);
    expect(codexHasOurs(join(fixture.options.homeDirectory, ".codex"))).toBe(false);
    expect(existsSync(fixture.paths.manifest)).toBe(false);
  });

  // L1: an Agent without entries has no location, so nothing old can be merged back later.
  it("records a location only for an Agent it wrote", () => {
    const { fixture, moved } = folders();
    apply({ ...moved, agents: ["codex"] });
    const record = readJson(fixture.paths.manifest);
    expect(record.version).toBe(2);
    expect(record).not.toHaveProperty("claudeConfigDirectory");
    expect(record).not.toHaveProperty("claudeMcpPath");
    expect(record).toHaveProperty("codexHomeDirectory");
  });

  it("writes version 3 exactly when the record names the Claude MCP file", () => {
    const { fixture, custom, moved } = folders();
    apply(moved);
    expect(readJson(fixture.paths.manifest)).toMatchObject({
      version: 3,
      claudeMcpPath: join(custom, ".claude.json"),
    });
    apply(fixture.options, "uninstall");
    apply(fixture.options);
    expect(readJson(fixture.paths.manifest).version).toBe(2);
  });

  it.each([
    ["another file name", (custom: string) => ({ claudeMcpPath: join(custom, "other.json") })],
    ["another folder", () => ({ claudeMcpPath: "/somewhere/else/.claude.json" })],
    ["a relative folder", () => ({ claudeConfigDirectory: "relative", claudeMcpPath: "relative/.claude.json" })],
    ["a relative Codex folder", () => ({ codexHomeDirectory: "relative" })],
  ])("refuses a record that names %s", (_name, edit) => {
    const { fixture, custom, moved } = folders();
    apply(moved);
    writeJson(fixture.paths.manifest, { ...readJson(fixture.paths.manifest), ...edit(custom) });
    const before = readFileSync(fixture.paths.manifest);
    for (const mode of ["install", "uninstall"] as const) {
      const plan = createAgentSetupPlan(moved, mode);
      expect(plan.conflicts.join()).toContain("安裝紀錄格式不受支援");
      expect(applyAgentSetupPlan(plan).applied).toBe(false);
    }
    expect(readFileSync(fixture.paths.manifest)).toEqual(before);
  });
});

describe("undo and recovery follow the records", () => {
  it("undoes an upgrade made while the variable names another folder", () => {
    const { fixture, custom, moved } = folders();
    apply(fixture.options);
    writeFileSync(fixture.paths.codexConfig, 'model = "again"\n');
    commit(fixture, moved);

    expect(undo(fixture).status).toBe("undone");
    expect(readFileSync(fixture.paths.codexConfig, "utf8")).toBe('model = "again"\n');
    expect(hasOurs(join(custom, ".claude.json"))).toBe(false);
  });

  // M4: App setup, App removal, a terminal setup elsewhere, then "Undo the last change" in the App.
  it("refuses to undo once the Agent's settings live in another folder", () => {
    const { fixture, custom, moved } = folders();
    apply(fixture.options);
    commit(fixture, fixture.options, "uninstall");
    apply(moved);

    expect(undo(fixture)).toMatchObject({ status: "refused", code: "location-moved" });
    expect(hasOurs(join(custom, ".claude.json"))).toBe(true);
    expect(hasOurs(fixture.paths.claudeJson)).toBe(false);
  });

  it("has nothing to undo after a first install was removed from the command line", () => {
    const fixture = createFixture();
    commit(fixture, fixture.options);
    apply(fixture.options, "uninstall");
    expect(undo(fixture)).toMatchObject({ status: "nothing-to-undo" });
  });

  // A crash leaves neither the earlier record nor the new one: the journal alone says where the files went.
  it("finishes a first install in custom folders interrupted before the record was written", () => {
    const { fixture, custom, moved } = folders();
    const codexHomeDirectory = join(fixture.temporaryRoot, "cx");
    commit(fixture, { ...moved, codexHomeDirectory });
    rmSync(fixture.paths.manifest);
    const journal = readJson(fixture.paths.journal);
    journal.state = "pending";
    for (const item of journal.items as { state: string; path: string }[]) {
      item.state = item.path === fixture.paths.manifest ? "planned" : "writing";
    }
    writeJson(fixture.paths.journal, journal);

    const recovery = recoverAgentSetupJournal(fixture.paths.journal, {
      homeDirectory: fixture.options.homeDirectory,
    });

    expect(recovery.status).toBe("recovered");
    expect(existsSync(join(custom, ".claude.json"))).toBe(false);
    expect(existsSync(join(codexHomeDirectory, "config.toml"))).toBe(false);
  });

  it("takes only the home directory, and still finishes a removal interrupted in a custom folder", () => {
    const { fixture, custom, moved } = folders();
    apply(moved);
    const record = readFileSync(fixture.paths.manifest);
    commit(fixture, fixture.options, "uninstall");
    const journal = readJson(fixture.paths.journal);
    journal.state = "pending";
    for (const item of journal.items as { state: string }[]) item.state = "writing";
    writeJson(fixture.paths.journal, journal);

    const recovery = recoverAgentSetupJournal(fixture.paths.journal, {
      homeDirectory: fixture.options.homeDirectory,
    });

    expect(recovery.status).toBe("recovered");
    expect(hasOurs(join(custom, ".claude.json"))).toBe(true);
    expect(readFileSync(fixture.paths.manifest)).toEqual(record);
  });

  it("writes the kept Agent's location back after an undo that could restore only part", () => {
    const { fixture, custom, moved } = folders();
    apply({ ...moved, agents: ["claude-code"] });
    commit(fixture, { ...moved, agents: ["codex"] });
    writeFileSync(join(custom, "settings.json"), "{}\n");
    writeFileSync(fixture.paths.codexConfig, 'model = "changed"\n');

    undo(fixture);

    const record = readJson(fixture.paths.manifest);
    expect(record.claudeMcpPath).toBe(join(custom, ".claude.json"));
    expect(record.version).toBe(3);
  });

  it("writes no location for an Agent the partial undo left without entries", () => {
    const fixture = createFixture();
    commit(fixture, fixture.options);
    writeFileSync(fixture.paths.codexSkill, "# mine now\n");

    expect(undo(fixture).status).toBe("needs-manual-repair");

    const record = readJson(fixture.paths.manifest);
    expect((record.components as { id: string }[]).map((entry) => entry.id)).toEqual(["codexSkill"]);
    expect(record).not.toHaveProperty("claudeConfigDirectory");
  });
});
