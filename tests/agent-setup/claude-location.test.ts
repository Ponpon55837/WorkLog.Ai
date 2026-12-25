import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  applyAgentSetupPlan,
  claudeLocation,
  createAgentSetupPlan,
  inspectAgentRegistrations,
  keptUnits,
} from "@work-intelligence/agent-setup";
import { writtenUnits } from "./conflicts.js";
import { createFixture, readJson, removeFixtures } from "./fixture.js";

afterEach(removeFixtures);

const servers = (path: string): string[] =>
  existsSync(path) ? Object.keys((readJson(path).mcpServers ?? {}) as Record<string, unknown>) : [];

describe("CLAUDE_CONFIG_DIR", () => {
  it("counts only an absolute value; empty and relative ones leave the defaults", () => {
    expect(claudeLocation({})).toEqual({});
    expect(claudeLocation({ CLAUDE_CONFIG_DIR: "" })).toEqual({});
    expect(claudeLocation({ CLAUDE_CONFIG_DIR: "relative/dir" })).toEqual({});
    expect(claudeLocation({ CLAUDE_CONFIG_DIR: "   " })).toEqual({});
    // Claude Code uses the value as it is, so a space that is part of the folder's name stays.
    expect(claudeLocation({ CLAUDE_CONFIG_DIR: "/srv/claude " })).toEqual({ claudeConfigDirectory: "/srv/claude " });
    expect(claudeLocation({ CLAUDE_CONFIG_DIR: "/srv/claude" })).toEqual({ claudeConfigDirectory: "/srv/claude" });
  });

  it("moves the MCP file, settings and skill together, and leaves ~/.claude.json alone", () => {
    const fixture = createFixture();
    const custom = join(fixture.temporaryRoot, "custom");
    const options = { ...fixture.options, claudeConfigDirectory: custom };
    expect(applyAgentSetupPlan(createAgentSetupPlan(options)).applied).toBe(true);

    expect(servers(join(custom, ".claude.json"))).toEqual(["work-intelligence"]);
    expect(servers(fixture.paths.claudeJson)).toEqual(["existing"]);
    expect(existsSync(join(custom, "settings.json"))).toBe(true);
    expect(existsSync(join(custom, "skills", "work-intelligence", "SKILL.md"))).toBe(true);
    expect(
      inspectAgentRegistrations(options).registrations.filter((entry) => entry.agent === "claude-code"),
    ).not.toEqual([]);
    expect(readJson(fixture.paths.manifest).claudeMcpPath).toBe(join(custom, ".claude.json"));
    expect(createAgentSetupPlan(options).mutations).toEqual([]);
  });

  it("writes no MCP path into a record for the default location", () => {
    const fixture = createFixture();
    applyAgentSetupPlan(createAgentSetupPlan(fixture.options));
    expect(readJson(fixture.paths.manifest)).not.toHaveProperty("claudeMcpPath");
  });

  it("reads an explicit ~/.claude the way Claude Code does: its own .claude.json", () => {
    const fixture = createFixture();
    const directory = join(fixture.options.homeDirectory, ".claude");
    applyAgentSetupPlan(createAgentSetupPlan({ ...fixture.options, claudeConfigDirectory: directory }));
    expect(servers(join(directory, ".claude.json"))).toEqual(["work-intelligence"]);
    expect(servers(fixture.paths.claudeJson)).toEqual(["existing"]);
  });

  // A release before this one wrote the MCP entry to ~/.claude.json whatever the variable said.
  it("holds back Claude Code alone for a record that wrote the MCP entry in the old place, and removes it from there", () => {
    const fixture = createFixture();
    const custom = join(fixture.temporaryRoot, "custom");
    const options = { ...fixture.options, claudeConfigDirectory: custom };
    applyAgentSetupPlan(createAgentSetupPlan({ ...options, claudeMcpPath: fixture.paths.claudeJson }));
    expect(servers(fixture.paths.claudeJson)).toContain("work-intelligence");
    expect(readJson(fixture.paths.manifest)).not.toHaveProperty("claudeMcpPath");
    writeFileSync(fixture.paths.codexConfig, 'model = "again"\n');

    const again = createAgentSetupPlan(options);
    expect(keptUnits(again).map((unit) => unit.id)).toEqual(["claudeSkill", "claude-code"]);
    expect(keptUnits(again)[0]!.conflicts.join()).toContain(join(custom, ".claude.json"));
    expect(writtenUnits(again)).toContain("codex");
    expect(applyAgentSetupPlan(again).applied).toBe(true);
    expect(servers(join(custom, ".claude.json"))).toEqual([]);
    expect(readJson(fixture.paths.manifest)).not.toHaveProperty("claudeMcpPath");

    const removal = createAgentSetupPlan(options, "uninstall");
    expect(applyAgentSetupPlan(removal).applied).toBe(true);
    expect(servers(fixture.paths.claudeJson)).toEqual(["existing"]);

    applyAgentSetupPlan(createAgentSetupPlan(options));
    expect(servers(join(custom, ".claude.json"))).toEqual(["work-intelligence"]);
    expect(servers(fixture.paths.claudeJson)).toEqual(["existing"]);
  });

  it("removes what was written in a custom location, whatever the variable says now", () => {
    const fixture = createFixture();
    const custom = join(fixture.temporaryRoot, "custom");
    mkdirSync(custom);
    applyAgentSetupPlan(createAgentSetupPlan({ ...fixture.options, claudeConfigDirectory: custom }));

    const removal = createAgentSetupPlan(fixture.options, "uninstall");
    expect(applyAgentSetupPlan(removal).applied).toBe(true);
    expect(servers(join(custom, ".claude.json"))).toEqual([]);
    expect(existsSync(fixture.paths.manifest)).toBe(false);
  });
});
