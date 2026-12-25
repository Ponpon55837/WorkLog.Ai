import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, it } from "vitest";
import {
  applyAgentSetupPlan,
  commandForAgentHook,
  createAgentSetupPlan,
  inspectAgentSkillCopies,
  inspectCodexHooksFeature,
  mcpRegistrationKind,
  type AgentSetupPlanOptions,
} from "@work-intelligence/agent-setup";
import { runAgentSetupCli } from "../../apps/server/src/agent-setup.js";
import { allConflicts, unitConflicts } from "../agent-setup/conflicts.js";
import { recordEntries, writtenUnits } from "../agent-setup/conflicts.js";

interface Fixture {
  temporaryRoot: string;
  options: AgentSetupPlanOptions;
  paths: {
    codexHome: string;
    claudeConfig: string;
    manifest: string;
    codexConfig: string;
    codexHooks: string;
    claudeJson: string;
    claudeSettings: string;
    codexSkill: string;
    codexLegacySkill: string;
    claudeSkill: string;
  };
  seedUserConfig(): Map<string, Buffer>;
}

const temporaryRoots: string[] = [];
const CODEX_POST_TOOL_USE_MATCHER = "^(apply_patch|.*(work_finalize_session|work_write_idempotent))$";
const CLAUDE_PRE_TOOL_USE_MATCHER = "^mcp__.*(work_finalize_session|work_write_idempotent)$";
const CODEX_PRE_TOOL_USE_MATCHER = "^.*(work_finalize_session|work_write_idempotent)$";
const LEGACY_CODEX_POST_TOOL_USE_MATCHER = "^(apply_patch|.*work_finalize_session)$";

function writeJson(path: string, value: unknown): Buffer {
  const bytes = Buffer.from(JSON.stringify(value, null, 2) + "\n", "utf8");
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, bytes);
  return bytes;
}

function readJson(path: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
}

function sha256(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function skillCopyStates(fixture: Fixture): Record<string, string> {
  return Object.fromEntries(
    inspectAgentSkillCopies(fixture.options.homeDirectory, fixture.options.repositoryRoot).map((item) => [
      item.componentId,
      item.state,
    ]),
  );
}

function createFixture(repositoryDirectoryName = "repo with space's name"): Fixture {
  const temporaryRoot = mkdtempSync(join(tmpdir(), "work-intelligence-agent-setup-test-"));
  temporaryRoots.push(temporaryRoot);
  const homeDirectory = join(temporaryRoot, "home");
  const repositoryRoot = join(temporaryRoot, repositoryDirectoryName);
  const codexHome = join(homeDirectory, ".codex");
  const claudeConfig = join(homeDirectory, ".claude");
  const paths = {
    codexHome,
    claudeConfig,
    manifest: join(homeDirectory, ".work-intelligence-agent-setup.json"),
    codexConfig: join(codexHome, "config.toml"),
    codexHooks: join(codexHome, "hooks.json"),
    claudeJson: join(homeDirectory, ".claude.json"),
    claudeSettings: join(claudeConfig, "settings.json"),
    codexSkill: join(homeDirectory, ".agents", "skills", "work-intelligence", "SKILL.md"),
    codexLegacySkill: join(codexHome, "skills", "work-intelligence", "SKILL.md"),
    claudeSkill: join(claudeConfig, "skills", "work-intelligence", "SKILL.md"),
  };
  mkdirSync(homeDirectory, { recursive: true });
  mkdirSync(join(repositoryRoot, ".agents", "skills", "work-intelligence"), { recursive: true });
  mkdirSync(join(repositoryRoot, "apps", "mcp", "dist"), { recursive: true });
  writeFileSync(
    join(repositoryRoot, ".agents", "skills", "work-intelligence", "SKILL.md"),
    "# Work Intelligence\n\nFixture skill v1.\n",
  );
  for (const filename of ["index.js", "launcher.js", "finalize-reminder.js", "codex-finalize-reminder.js"]) {
    writeFileSync(join(repositoryRoot, "apps", "mcp", "dist", filename), `// fixture ${filename}\n`);
  }

  const options: AgentSetupPlanOptions = {
    homeDirectory,
    repositoryRoot,
    now: new Date("2026-09-28T12:34:56.000Z"),
    language: "zh-TW",
  };

  return {
    temporaryRoot,
    options,
    paths,
    seedUserConfig() {
      const codexConfig = Buffer.from(
        '# Existing Codex preferences\nmodel = "fixture-model"\n\n[features]\nexperimental_feature = true\n',
        "utf8",
      );
      mkdirSync(codexHome, { recursive: true });
      writeFileSync(paths.codexConfig, codexConfig);
      const codexHooks = writeJson(paths.codexHooks, {
        hooks: {
          Stop: [{ hooks: [{ type: "command", command: "node user-stop.js" }] }],
          UserNotification: [{ hooks: [{ type: "command", command: "node user-notification.js" }] }],
        },
        userSetting: { keep: true },
      });
      const claudeJson = writeJson(paths.claudeJson, {
        projects: { "/fixture/project": { allowedTools: ["Read"] } },
        mcpServers: { existing: { command: "node", args: ["existing-server.js"] } },
      });
      const claudeSettings = writeJson(paths.claudeSettings, {
        hooks: {
          Stop: [{ hooks: [{ type: "command", command: "node existing-claude-stop.js" }] }],
          Notification: [{ hooks: [{ type: "command", command: "node notify.js" }] }],
        },
        userSetting: "preserve me",
      });
      return new Map([
        [paths.codexConfig, codexConfig],
        [paths.codexHooks, codexHooks],
        [paths.claudeJson, claudeJson],
        [paths.claudeSettings, claudeSettings],
      ]);
    },
  };
}

function install(fixture: Fixture): ReturnType<typeof applyAgentSetupPlan> {
  const plan = createAgentSetupPlan(fixture.options);
  expect(allConflicts(plan)).toEqual([]);
  const result = applyAgentSetupPlan(plan);
  expect(result.applied).toBe(true);
  return result;
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Expected an object in the setup fixture.");
  }
  return value as Record<string, unknown>;
}

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

describe("Agent setup", () => {
  it("keeps preview and a declined confirmation read-only", async () => {
    const fixture = createFixture();
    const { homeDirectory } = fixture.options;
    const plan = createAgentSetupPlan(fixture.options);

    expect(allConflicts(plan)).toEqual([]);
    expect(plan.mutations.length).toBeGreaterThan(0);
    expect(readdirSync(homeDirectory)).toEqual([]);
    expect(existsSync(fixture.paths.codexHome)).toBe(false);
    expect(existsSync(fixture.paths.claudeConfig)).toBe(false);
    expect(existsSync(join(homeDirectory, ".agents"))).toBe(false);
    expect(existsSync(fixture.paths.manifest)).toBe(false);

    const printed: string[] = [];
    let confirmationCount = 0;
    const exitCode = await runAgentSetupCli([], {
      ...fixture.options,
      print: (message) => printed.push(message),
      confirm: async () => {
        confirmationCount += 1;
        return false;
      },
    });

    expect(exitCode).toBe(0);
    expect(confirmationCount).toBe(1);
    expect(printed.some((message) => message.includes("已取消"))).toBe(true);
    const projectInstruction = printed.find((message) => message.includes("## Work Intelligence")) ?? "";
    expect(projectInstruction).toContain("透過 `work_read` 執行一次 `work_get_context`");
    expect(projectInstruction).not.toContain("執行 `work_get_project_status`");
    expect(projectInstruction).toContain("透過 `work_write_idempotent` 執行 operation `work_finalize_session`");
    expect(projectInstruction).toContain("work-intelligence://agent/tool-contracts/<operation>");
    expect(readdirSync(homeDirectory)).toEqual([]);
    expect(existsSync(fixture.paths.codexHome)).toBe(false);
    expect(existsSync(fixture.paths.claudeConfig)).toBe(false);
    expect(existsSync(join(homeDirectory, ".agents"))).toBe(false);
  });

  it("skips the Claude Code manual registration when its plugin is enabled", () => {
    const fixture = createFixture();
    writeJson(fixture.paths.claudeSettings, { enabledPlugins: { "work-intelligence@synthetic-market": true } });
    const plan = createAgentSetupPlan(fixture.options);

    expect(allConflicts(plan)).toEqual([]);
    expect(plan.actions.join("\n")).toContain("Claude Code 已啟用 work-intelligence plugin，略過手動註冊");
    expect(plan.actions.join("\n")).not.toContain("Codex 已啟用");
    const touched = plan.mutations.map((mutation) => mutation.path);
    expect(touched).not.toContain(fixture.paths.claudeSkill);
    expect(touched).not.toContain(fixture.paths.claudeJson);
    expect(touched).not.toContain(fixture.paths.claudeSettings);
    expect(touched).toContain(fixture.paths.codexSkill);
    expect(touched).toContain(fixture.paths.codexConfig);
    expect(touched).toContain(fixture.paths.codexHooks);
  });

  it("skips the Codex manual registration when its plugin is enabled", () => {
    const fixture = createFixture();
    mkdirSync(fixture.paths.codexHome, { recursive: true });
    writeFileSync(fixture.paths.codexConfig, '[plugins."work-intelligence@synthetic-market"]\nenabled = true\n');
    const plan = createAgentSetupPlan(fixture.options);

    expect(allConflicts(plan)).toEqual([]);
    expect(plan.actions.join("\n")).toContain("Codex 已啟用 work-intelligence plugin，略過手動註冊");
    expect(plan.actions.join("\n")).not.toContain("Claude Code 已啟用");
    const touched = plan.mutations.map((mutation) => mutation.path);
    expect(touched).not.toContain(fixture.paths.codexSkill);
    expect(touched).not.toContain(fixture.paths.codexLegacySkill);
    expect(touched).not.toContain(fixture.paths.codexConfig);
    expect(touched).not.toContain(fixture.paths.codexHooks);
    expect(touched).toContain(fixture.paths.claudeSkill);
    expect(touched).toContain(fixture.paths.claudeJson);
    expect(touched).toContain(fixture.paths.claudeSettings);
  });

  it("registers both Agents when no plugin is enabled or the plugin entry is disabled", () => {
    const fixture = createFixture();
    writeJson(fixture.paths.claudeSettings, { enabledPlugins: { "work-intelligence@synthetic-market": false } });
    const plan = createAgentSetupPlan(fixture.options);

    expect(plan.actions.join("\n")).not.toContain("已啟用 work-intelligence plugin");
    const touched = plan.mutations.map((mutation) => mutation.path);
    for (const path of [
      fixture.paths.claudeSkill,
      fixture.paths.claudeJson,
      fixture.paths.codexSkill,
      fixture.paths.codexConfig,
      fixture.paths.codexHooks,
    ]) {
      expect(touched).toContain(path);
    }
  });

  it("keeps uninstall independent of an enabled plugin", () => {
    const fixture = createFixture();
    const install = createAgentSetupPlan(fixture.options);
    expect(applyAgentSetupPlan(install).applied).toBe(true);
    writeJson(fixture.paths.claudeSettings, {
      ...readJson(fixture.paths.claudeSettings),
      enabledPlugins: { "work-intelligence@synthetic-market": true },
    });
    const uninstall = createAgentSetupPlan(fixture.options, "uninstall");
    expect(uninstall.actions.join("\n")).not.toContain("已啟用 work-intelligence plugin");
    expect(uninstall.mutations.map((mutation) => mutation.path)).toContain(fixture.paths.claudeSkill);
  });

  it("backs up exact originals, preserves unrelated client settings, and becomes idempotent", () => {
    const fixture = createFixture();
    const originalFiles = fixture.seedUserConfig();
    const plan = createAgentSetupPlan(fixture.options);

    expect(allConflicts(plan)).toEqual([]);
    const result = applyAgentSetupPlan(plan);
    expect(result.applied).toBe(true);
    for (const mutation of plan.mutations) {
      if (!mutation.backupPath) continue;
      expect(readFileSync(mutation.backupPath)).toEqual(originalFiles.get(mutation.path));
    }

    const codexConfig = readFileSync(fixture.paths.codexConfig, "utf8");
    const originalCodexConfig = originalFiles.get(fixture.paths.codexConfig);
    if (!originalCodexConfig) throw new Error("The original Codex config fixture is missing.");
    expect(codexConfig.startsWith(originalCodexConfig.toString("utf8"))).toBe(true);
    expect(codexConfig).toContain("[mcp_servers.work-intelligence]");
    const claudeConfig = readJson(fixture.paths.claudeJson);
    expect(object(claudeConfig.projects)).toEqual({ "/fixture/project": { allowedTools: ["Read"] } });
    expect(object(claudeConfig.mcpServers).existing).toEqual({ command: "node", args: ["existing-server.js"] });
    expect(object(claudeConfig.mcpServers)["work-intelligence"]).toBeDefined();

    const claudeSettings = readJson(fixture.paths.claudeSettings);
    expect(object(claudeSettings).userSetting).toBe("preserve me");
    expect(object(claudeSettings.hooks).Stop as unknown[]).toHaveLength(2);
    expect(object(claudeSettings.hooks).Notification as unknown[]).toHaveLength(1);
    expect(object(claudeSettings.hooks).PreCompact).toEqual([
      { hooks: [{ type: "command", command: expect.stringContaining("finalize-reminder.js") as unknown }] },
    ]);
    expect(object(claudeSettings.hooks).SessionStart).toEqual([
      {
        matcher: "compact",
        hooks: [{ type: "command", command: expect.stringContaining("finalize-reminder.js") as unknown }],
      },
    ]);
    expect(object(claudeSettings.hooks).PreToolUse).toEqual([
      {
        matcher: CLAUDE_PRE_TOOL_USE_MATCHER,
        hooks: [{ type: "command", command: expect.stringContaining("finalize-reminder.js") as unknown }],
      },
    ]);
    expect(plan.actions).toContain("加入 Claude PreCompact hook。");
    expect(plan.actions).toContain("加入 Claude PreToolUse hook。");
    expect(plan.actions).toContain("加入 Codex SessionStart（compact）hook。");

    const codexHooks = readJson(fixture.paths.codexHooks);
    expect(object(codexHooks).userSetting).toEqual({ keep: true });
    expect(object(codexHooks.hooks).Stop as unknown[]).toHaveLength(2);
    expect(object(codexHooks.hooks).PostToolUse as unknown[]).toHaveLength(1);
    expect(object(codexHooks.hooks).UserPromptSubmit as unknown[]).toHaveLength(1);
    expect(object(codexHooks.hooks).UserNotification as unknown[]).toHaveLength(1);
    expect((object(codexHooks.hooks).SessionStart as Array<Record<string, unknown>>)[0]?.matcher).toBe("compact");
    expect((object(codexHooks.hooks).PreToolUse as Array<Record<string, unknown>>)[0]?.matcher).toBe(
      CODEX_PRE_TOOL_USE_MATCHER,
    );
    expect((object(codexHooks.hooks).PostToolUse as Array<Record<string, unknown>>)[0]?.matcher).toBe(
      CODEX_POST_TOOL_USE_MATCHER,
    );

    const manifest = readJson(fixture.paths.manifest);
    const componentIds = (manifest.components as Array<{ id: string }>).map((component) => component.id);
    expect(componentIds).toContain("codexSkill");
    expect(componentIds).toContain("codexLegacySkill");
    expect(componentIds).toContain("claudeSkill");
    for (const id of [
      "claudePreCompactHook",
      "claudePreToolUseHook",
      "claudeSessionStartHook",
      "codexPreToolUseHook",
      "codexSessionStartHook",
    ]) {
      expect(componentIds).toContain(id);
    }

    const secondPlan = createAgentSetupPlan(fixture.options);
    expect(allConflicts(secondPlan)).toEqual([]);
    expect(secondPlan.mutations).toEqual([]);

    expect(applyAgentSetupPlan(createAgentSetupPlan(fixture.options, "uninstall")).applied).toBe(true);
    const restoredClaude = object(readJson(fixture.paths.claudeSettings).hooks);
    expect(restoredClaude.PreCompact).toEqual([]);
    expect(restoredClaude.PreToolUse).toEqual([]);
    expect(restoredClaude.SessionStart).toEqual([]);
    expect(restoredClaude.Stop as unknown[]).toHaveLength(1);
    expect(object(readJson(fixture.paths.codexHooks).hooks).SessionStart).toEqual([]);
  });

  it("upgrades an owned legacy Codex matcher to include the dispatcher while preserving one hook", () => {
    const fixture = createFixture();
    install(fixture);

    const codexHooks = readJson(fixture.paths.codexHooks);
    const hooks = object(codexHooks.hooks);
    const postToolUse = hooks.PostToolUse as Array<Record<string, unknown>>;
    if (!postToolUse[0]) throw new Error("The managed PostToolUse hook fixture is missing.");
    postToolUse[0].matcher = LEGACY_CODEX_POST_TOOL_USE_MATCHER;
    writeJson(fixture.paths.codexHooks, codexHooks);

    const manifest = readJson(fixture.paths.manifest);
    const components = manifest.components as Array<Record<string, unknown>>;
    const managedHook = components.find((component) => component.id === "codexPostToolUseHook");
    if (!managedHook) throw new Error("The managed PostToolUse manifest entry is missing.");
    object(managedHook.expected).matcher = LEGACY_CODEX_POST_TOOL_USE_MATCHER;
    writeJson(fixture.paths.manifest, manifest);

    const upgradePlan = createAgentSetupPlan(fixture.options);
    expect(allConflicts(upgradePlan)).toEqual([]);
    expect(applyAgentSetupPlan(upgradePlan).applied).toBe(true);

    const updatedHooks = readJson(fixture.paths.codexHooks);
    const updatedPostToolUse = object(updatedHooks.hooks).PostToolUse as Array<Record<string, unknown>>;
    expect(updatedPostToolUse).toHaveLength(1);
    expect(updatedPostToolUse[0]?.matcher).toBe(CODEX_POST_TOOL_USE_MATCHER);
  });

  it("keeps hand-written registrations and hooks that already point to this repository, upgrading a direct server registration and a legacy matcher", () => {
    const fixture = createFixture();
    const { repositoryRoot } = fixture.options;
    const serverPath = join(repositoryRoot, "apps", "mcp", "dist", "index.js");
    const claudeHook = join(repositoryRoot, "apps", "mcp", "dist", "finalize-reminder.js");
    const codexHook = join(repositoryRoot, "apps", "mcp", "dist", "codex-finalize-reminder.js");
    // Double-quoted as a user would write it; JSON.stringify would double Windows backslashes.
    const absoluteNodeCommand = `/usr/local/bin/node "${codexHook}"`;
    mkdirSync(fixture.paths.codexHome, { recursive: true });
    const codexConfig = Buffer.from(
      [
        "[mcp_servers.work-intelligence]",
        'command = "/usr/local/bin/pnpm"',
        `args = ["--dir", ${JSON.stringify(repositoryRoot)}, "start:mcp"]`,
        "",
        "[mcp_servers.work-intelligence.env]",
        'WORK_INTELLIGENCE_DB = "/fixture/work-intelligence.sqlite"',
        "",
      ].join("\n"),
      "utf8",
    );
    writeFileSync(fixture.paths.codexConfig, codexConfig);
    const claudeJson = writeJson(fixture.paths.claudeJson, {
      mcpServers: { "work-intelligence": { command: "/usr/local/bin/node", args: [serverPath] } },
    });
    const claudeSettings = writeJson(fixture.paths.claudeSettings, {
      hooks: {
        Stop: [{ hooks: [{ type: "command", command: "/usr/local/bin/node", args: [claudeHook], timeout: 10 }] }],
      },
    });
    writeJson(fixture.paths.codexHooks, {
      hooks: {
        PostToolUse: [
          {
            matcher: LEGACY_CODEX_POST_TOOL_USE_MATCHER,
            hooks: [{ type: "command", command: absoluteNodeCommand, timeout: 3, statusMessage: "Checking" }],
          },
        ],
        Stop: [{ hooks: [{ type: "command", command: absoluteNodeCommand }] }],
        UserPromptSubmit: [{ hooks: [{ type: "command", command: absoluteNodeCommand }] }],
      },
    });

    const plan = createAgentSetupPlan(fixture.options);
    expect(allConflicts(plan)).toEqual([]);
    expect(plan.actions).toContain("保留既有 Codex MCP 註冊：已指向這個 Work Intelligence，不修改。");
    expect(plan.actions).toContain(
      "更新既有 Claude MCP 註冊：改用 MCP launcher，建置更新後不必重新連線；其餘自訂設定保留。",
    );
    expect(plan.actions).toContain("保留既有 Claude Stop hook：已指向這個 Work Intelligence，不修改。");
    expect(plan.actions).toContain("更新既有 Codex PostToolUse hook 的 matcher，其餘自訂設定保留。");
    expect(applyAgentSetupPlan(plan).applied).toBe(true);

    expect(readFileSync(fixture.paths.codexConfig)).toEqual(codexConfig);
    expect(claudeJson.toString("utf8")).toContain("index.js");
    expect(object(readJson(fixture.paths.claudeJson).mcpServers)["work-intelligence"]).toEqual({
      command: "/usr/local/bin/node",
      args: [join(repositoryRoot, "apps", "mcp", "dist", "launcher.js")],
    });
    const claudeHooks = object(readJson(fixture.paths.claudeSettings).hooks);
    expect(claudeHooks.Stop).toEqual(object(JSON.parse(claudeSettings.toString("utf8")).hooks).Stop);
    expect(claudeHooks.PreCompact as unknown[]).toHaveLength(1);
    expect(claudeHooks.PreToolUse as unknown[]).toHaveLength(1);
    expect((claudeHooks.SessionStart as Array<Record<string, unknown>>)[0]?.matcher).toBe("compact");
    const codexHooks = object(readJson(fixture.paths.codexHooks).hooks);
    expect(codexHooks.PostToolUse).toEqual([
      {
        matcher: CODEX_POST_TOOL_USE_MATCHER,
        hooks: [{ type: "command", command: absoluteNodeCommand, timeout: 3, statusMessage: "Checking" }],
      },
    ]);
    expect(codexHooks.Stop as unknown[]).toHaveLength(1);
    expect(codexHooks.UserPromptSubmit as unknown[]).toHaveLength(1);
    const componentIds = (readJson(fixture.paths.manifest).components as Array<{ id: string }>).map(({ id }) => id);
    expect(componentIds.sort()).toEqual([
      "claudePreCompactHook",
      "claudePreToolUseHook",
      "claudeSessionStartHook",
      "claudeSkill",
      "codexLegacySkill",
      "codexPreToolUseHook",
      "codexSessionStartHook",
      "codexSkill",
    ]);

    const secondPlan = createAgentSetupPlan(fixture.options);
    expect(allConflicts(secondPlan)).toEqual([]);
    expect(secondPlan.mutations).toEqual([]);
  });

  it("registers the MCP launcher, not the server entry point", () => {
    const fixture = createFixture();
    const launcherPath = join(fixture.options.repositoryRoot, "apps", "mcp", "dist", "launcher.js");
    const plan = createAgentSetupPlan(fixture.options);
    expect(allConflicts(plan)).toEqual([]);
    expect(applyAgentSetupPlan(plan).applied).toBe(true);

    expect(object(readJson(fixture.paths.claudeJson).mcpServers)["work-intelligence"]).toEqual({
      type: "stdio",
      command: "node",
      args: [launcherPath],
    });
    expect(readFileSync(fixture.paths.codexConfig, "utf8")).toContain(`args = [${JSON.stringify(launcherPath)}]`);
  });

  it("upgrades an owned server-entry registration from an earlier setup to the launcher", () => {
    const fixture = createFixture();
    const { repositoryRoot } = fixture.options;
    const serverPath = join(repositoryRoot, "apps", "mcp", "dist", "index.js");
    const launcherPath = join(repositoryRoot, "apps", "mcp", "dist", "launcher.js");
    expect(applyAgentSetupPlan(createAgentSetupPlan(fixture.options)).applied).toBe(true);
    const swapPath = (value: unknown): unknown =>
      typeof value === "string"
        ? value
            .replaceAll(JSON.stringify(launcherPath), JSON.stringify(serverPath))
            .replaceAll(launcherPath, serverPath)
        : Array.isArray(value)
          ? value.map(swapPath)
          : value && typeof value === "object"
            ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, swapPath(item)]))
            : value;
    for (const path of [fixture.paths.claudeJson, fixture.paths.manifest]) writeJson(path, swapPath(readJson(path)));
    writeFileSync(fixture.paths.codexConfig, swapPath(readFileSync(fixture.paths.codexConfig, "utf8")) as string);
    expect(readFileSync(fixture.paths.codexConfig, "utf8")).not.toContain("launcher.js");

    const plan = createAgentSetupPlan(fixture.options);
    expect(allConflicts(plan)).toEqual([]);
    expect(applyAgentSetupPlan(plan).applied).toBe(true);
    expect(object(readJson(fixture.paths.claudeJson).mcpServers)["work-intelligence"]).toMatchObject({
      args: [launcherPath],
    });
    expect(readFileSync(fixture.paths.codexConfig, "utf8")).toContain(JSON.stringify(launcherPath));
    expect(readFileSync(fixture.paths.codexConfig, "utf8")).not.toContain("index.js");
    expect(createAgentSetupPlan(fixture.options).mutations).toEqual([]);
  });

  it("upgrades a hand-written direct Codex registration in place and keeps its other tables", () => {
    const fixture = createFixture();
    const { repositoryRoot } = fixture.options;
    const serverPath = join(repositoryRoot, "apps", "mcp", "dist", "index.js");
    const launcherPath = join(repositoryRoot, "apps", "mcp", "dist", "launcher.js");
    mkdirSync(fixture.paths.codexHome, { recursive: true });
    const lines = [
      'model = "fixture"',
      "",
      "[mcp_servers.work-intelligence]",
      'command = "node"',
      `args = [${JSON.stringify(serverPath)}]`,
      "",
      "[mcp_servers.work-intelligence.env]",
      'WORK_INTELLIGENCE_DB = "/fixture/work-intelligence.sqlite"',
      "",
    ];
    writeFileSync(fixture.paths.codexConfig, lines.join("\n"));

    const plan = createAgentSetupPlan(fixture.options);
    expect(allConflicts(plan)).toEqual([]);
    expect(plan.actions).toContain(
      "更新既有 Codex MCP 註冊：改用 MCP launcher，建置更新後不必重新連線；其餘自訂設定保留。",
    );
    expect(applyAgentSetupPlan(plan).applied).toBe(true);
    expect(readFileSync(fixture.paths.codexConfig, "utf8")).toBe(
      lines.join("\n").replace(JSON.stringify(serverPath), JSON.stringify(launcherPath)),
    );
    const componentIds = (readJson(fixture.paths.manifest).components as Array<{ id: string }>).map(({ id }) => id);
    expect(componentIds).not.toContain("codexMcp");
  });

  it("upgrades a direct Codex registration by its value even when a comment repeats the path", () => {
    const fixture = createFixture();
    const serverPath = join(fixture.options.repositoryRoot, "apps", "mcp", "dist", "index.js");
    const launcherPath = join(fixture.options.repositoryRoot, "apps", "mcp", "dist", "launcher.js");
    mkdirSync(fixture.paths.codexHome, { recursive: true });
    const config = [
      `# was ${JSON.stringify(serverPath)}`,
      "[mcp_servers.work-intelligence]",
      'command = "node"',
      `args = [${JSON.stringify(serverPath)}]`,
      "",
    ].join("\n");
    writeFileSync(fixture.paths.codexConfig, config);
    const plan = createAgentSetupPlan(fixture.options);
    expect(allConflicts(plan)).toEqual([]);
    expect(plan.actions).toContain(
      "更新既有 Codex MCP 註冊：改用 MCP launcher，建置更新後不必重新連線；其餘自訂設定保留。",
    );
    expect(applyAgentSetupPlan(plan).applied).toBe(true);
    expect(readFileSync(fixture.paths.codexConfig, "utf8")).toBe(
      config.replace(`args = [${JSON.stringify(serverPath)}]`, `args = [${JSON.stringify(launcherPath)}]`),
    );
  });

  it("recognises Windows-style separators and node.exe in MCP registrations", () => {
    const repositoryRoot = join(tmpdir(), "Work Intelligence");
    const windowsStyle = (relativePath: string) => join(repositoryRoot, relativePath).replaceAll("/", "\\");
    expect(
      mcpRegistrationKind(
        { command: "C:\\Program Files\\nodejs\\node.exe", args: [windowsStyle("apps/mcp/dist/launcher.js")] },
        repositoryRoot,
      ),
    ).toBe("launcher");
    expect(
      mcpRegistrationKind({ command: "node.exe", args: [windowsStyle("apps/mcp/dist/index.js")] }, repositoryRoot),
    ).toBe("direct");
    expect(
      mcpRegistrationKind(
        { command: "pnpm.cmd", args: ["--dir", repositoryRoot.replaceAll("/", "\\"), "start:mcp"] },
        repositoryRoot,
      ),
    ).toBe("launcher");
    expect(mcpRegistrationKind({ command: "node", args: ["C:\\elsewhere\\launcher.js"] }, repositoryRoot)).toBe(
      "other",
    );
  });

  it("does not treat a path-only echo command as an equivalent MCP server or hook", () => {
    const fixture = createFixture();
    const { repositoryRoot } = fixture.options;
    const serverPath = join(repositoryRoot, "apps", "mcp", "dist", "index.js");
    const claudeHook = join(repositoryRoot, "apps", "mcp", "dist", "finalize-reminder.js");
    const codexHook = join(repositoryRoot, "apps", "mcp", "dist", "codex-finalize-reminder.js");

    mkdirSync(fixture.paths.codexHome, { recursive: true });
    writeFileSync(
      fixture.paths.codexConfig,
      ["[mcp_servers.work-intelligence]", 'command = "echo"', `args = [${JSON.stringify(serverPath)}]`, ""].join("\n"),
    );
    writeJson(fixture.paths.claudeJson, {
      mcpServers: { "work-intelligence": { command: "echo", args: [serverPath] } },
    });
    writeJson(fixture.paths.claudeSettings, {
      hooks: { Stop: [{ hooks: [{ type: "command", command: `echo ${claudeHook}` }] }] },
    });
    writeJson(fixture.paths.codexHooks, {
      hooks: {
        PostToolUse: [
          {
            matcher: LEGACY_CODEX_POST_TOOL_USE_MATCHER,
            hooks: [{ type: "command", command: "echo", args: [codexHook] }],
          },
        ],
        Stop: [{ hooks: [{ type: "command", command: `echo ${codexHook}` }] }],
      },
    });

    const plan = createAgentSetupPlan(fixture.options);
    expect(plan.actions).not.toContain("保留既有 Codex MCP 註冊：已指向這個 Work Intelligence，不修改。");
    expect(plan.actions).not.toContain("保留既有 Claude MCP 註冊：已指向這個 Work Intelligence，不修改。");
    expect(plan.actions).not.toContain("保留既有 Claude Stop hook：已指向這個 Work Intelligence，不修改。");
    expect(plan.actions).not.toContain("更新既有 Codex PostToolUse hook 的 matcher，其餘自訂設定保留。");
    expect(plan.actions).not.toContain("保留既有 Codex Stop hook：已指向這個 Work Intelligence，不修改。");
    expect(unitConflicts(plan)).toContain("Claude MCP 註冊 已有不同設定，保留且拒絕覆寫。");
    expect(unitConflicts(plan)).toContainEqual(expect.stringContaining("已有手動寫的 mcp_servers.work-intelligence"));
    expect(unitConflicts(plan)).toContain("Claude Stop hook 有已自訂的相似設定，保留且拒絕新增重複項目。");
    expect(unitConflicts(plan)).toContain("Codex PostToolUse hook 有已自訂的相似設定，保留且拒絕新增重複項目。");
    expect(unitConflicts(plan)).toContain("Codex Stop hook 有已自訂的相似設定，保留且拒絕新增重複項目。");
    expect(writtenUnits(plan)).toEqual(["codexSkill", "codexLegacySkill", "claudeSkill"]);
    expect(applyAgentSetupPlan(plan).applied).toBe(true);
  });

  it("still refuses a Work Intelligence registration that points to another repository", () => {
    const fixture = createFixture();
    mkdirSync(fixture.paths.codexHome, { recursive: true });
    writeFileSync(
      fixture.paths.codexConfig,
      '[mcp_servers.work-intelligence]\ncommand = "pnpm"\nargs = ["--dir", "/elsewhere/WorkLog.Ai", "start:mcp"]\n',
    );
    writeJson(fixture.paths.claudeJson, {
      mcpServers: { "work-intelligence": { command: "node", args: ["/elsewhere/apps/mcp/dist/index.js"] } },
    });

    const plan = createAgentSetupPlan(fixture.options);
    expect(unitConflicts(plan)).toContainEqual(expect.stringContaining("已有手動寫的 mcp_servers.work-intelligence"));
    expect(unitConflicts(plan)).toContain("Claude MCP 註冊 已有不同設定，保留且拒絕覆寫。");
  });

  it("keeps skill copies current by content hash and reports source drift as stale", () => {
    const fixture = createFixture();
    expect(skillCopyStates(fixture)).toEqual({
      codexSkill: "missing",
      codexLegacySkill: "missing",
      claudeSkill: "missing",
    });

    install(fixture);
    expect(skillCopyStates(fixture)).toEqual({
      codexSkill: "current",
      codexLegacySkill: "current",
      claudeSkill: "current",
    });
    const initialSkillCopies = new Map(
      [fixture.paths.codexSkill, fixture.paths.codexLegacySkill, fixture.paths.claudeSkill].map((path) => [
        path,
        readFileSync(path),
      ]),
    );

    writeFileSync(
      join(fixture.options.repositoryRoot, ".agents", "skills", "work-intelligence", "SKILL.md"),
      "# Work Intelligence\n\nFixture skill v2.\n",
    );
    expect(skillCopyStates(fixture)).toEqual({ codexSkill: "stale", codexLegacySkill: "stale", claudeSkill: "stale" });

    const updatePlan = createAgentSetupPlan(fixture.options);
    expect(allConflicts(updatePlan)).toEqual([]);
    const skillPaths = [fixture.paths.codexSkill, fixture.paths.codexLegacySkill, fixture.paths.claudeSkill].sort();
    const skillBackups = updatePlan.mutations.filter(
      (mutation) => skillPaths.includes(mutation.path) && mutation.backupPath,
    );
    expect(skillBackups.map((mutation) => mutation.path).sort()).toEqual(skillPaths);
    expect(applyAgentSetupPlan(updatePlan).applied).toBe(true);
    for (const mutation of skillBackups) {
      if (!mutation.backupPath) continue;
      expect(readFileSync(mutation.backupPath)).toEqual(initialSkillCopies.get(mutation.path));
    }
    expect(skillCopyStates(fixture)).toEqual({
      codexSkill: "current",
      codexLegacySkill: "current",
      claudeSkill: "current",
    });
  });

  it("upgrades unrecorded skill copies of a committed version but still refuses customised copies", () => {
    const fixture = createFixture();
    const repositoryRoot = fixture.options.repositoryRoot;
    const skillSource = join(repositoryRoot, ".agents", "skills", "work-intelligence", "SKILL.md");
    const git = (...args: string[]) => {
      const result = spawnSync(
        "git",
        ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", "-c", "core.autocrlf=false", ...args],
        { cwd: repositoryRoot, encoding: "utf8" },
      );
      expect(result.status, result.stderr).toBe(0);
    };
    git("init", "-q");
    git("add", ".agents/skills/work-intelligence/SKILL.md");
    git("commit", "-q", "-m", "skill v1");
    const previousSkill = readFileSync(skillSource);
    writeFileSync(skillSource, "# Work Intelligence\n\nFixture skill v2.\n");
    git("commit", "-q", "-am", "skill v2");

    for (const path of [fixture.paths.codexSkill, fixture.paths.codexLegacySkill]) {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, previousSkill);
    }
    mkdirSync(dirname(fixture.paths.claudeSkill), { recursive: true });
    writeFileSync(fixture.paths.claudeSkill, "# Work Intelligence\n\nMy own notes.\n");

    const refused = createAgentSetupPlan(fixture.options);
    expect(unitConflicts(refused)).toEqual([expect.stringContaining("已有不同內容")]);
    expect(unitConflicts(refused)[0]).toContain(".claude");

    rmSync(fixture.paths.claudeSkill);
    const plan = createAgentSetupPlan(fixture.options);
    expect(allConflicts(plan)).toEqual([]);
    expect(applyAgentSetupPlan(plan).applied).toBe(true);
    expect(skillCopyStates(fixture)).toEqual({
      codexSkill: "current",
      codexLegacySkill: "current",
      claudeSkill: "current",
    });
    for (const path of [fixture.paths.codexSkill, fixture.paths.codexLegacySkill]) {
      const backupPath = plan.mutations.find((mutation) => mutation.path === path)?.backupPath;
      expect(backupPath && readFileSync(backupPath)).toEqual(previousSkill);
    }
  }, 30_000);

  it("refuses to register paths when any required build output is missing", () => {
    const fixture = createFixture();
    rmSync(join(fixture.options.repositoryRoot, "apps", "mcp", "dist", "codex-finalize-reminder.js"));

    const plan = createAgentSetupPlan(fixture.options);
    expect(plan.conflicts.some((conflict) => conflict.includes("pnpm build"))).toBe(true);
    expect(applyAgentSetupPlan(plan).applied).toBe(false);
    expect(readdirSync(fixture.options.homeDirectory)).toEqual([]);
    expect(existsSync(fixture.paths.codexHome)).toBe(false);
    expect(existsSync(fixture.paths.claudeConfig)).toBe(false);
  });

  it.each([
    ["quoted table keys", '["mcp_servers"."work-intelligence"]\ncommand = "node"\n'],
    ["quoted parent and child keys", '["mcp_servers"]\n"work-intelligence" = { command = "node" }\n'],
    ["quoted inline-table root key", '"mcp_servers" = { "work-intelligence" = { command = "node" } }\n'],
    [
      "a prior unsupported Unicode-escaped header followed by a target table",
      '[user."\\U00000041"]\nvalue = 1\n\n[mcp_servers."work-intelligence"]\ncommand = "node"\n',
    ],
  ])("refuses an existing Codex MCP entry written with %s", (_description, toml) => {
    const fixture = createFixture();
    mkdirSync(dirname(fixture.paths.codexConfig), { recursive: true });
    writeFileSync(fixture.paths.codexConfig, toml);

    const plan = createAgentSetupPlan(fixture.options);
    expect(unitConflicts(plan).some((conflict) => conflict.includes("mcp_servers"))).toBe(true);
    expect(writtenUnits(plan)).toEqual(["codexSkill", "codexLegacySkill", "claudeSkill", "claude-code"]);
    expect(applyAgentSetupPlan(plan).applied).toBe(true);
    expect(readFileSync(fixture.paths.codexConfig, "utf8")).toBe(toml);
    expect(existsSync(fixture.paths.codexHooks)).toBe(false);
    expect(recordEntries(readFileSync(fixture.paths.manifest, "utf8"), /^codex(?!.*Skill)/)).toEqual([]);
  });

  it.each([
    ["features table", "[features]\nhooks = false\n"],
    ["quoted features table", '["features"]\nhooks = false\n'],
    ["dotted key", "features.hooks = false\n"],
    ["quoted feature key", '[features]\n"hooks" = false\n'],
    ["deprecated alias", "[features]\ncodex_hooks = false\n"],
  ])("does not install Codex hooks when %s disables them", (_description, toml) => {
    const fixture = createFixture();
    mkdirSync(dirname(fixture.paths.codexConfig), { recursive: true });
    writeFileSync(fixture.paths.codexConfig, toml);

    expect(inspectCodexHooksFeature(fixture.options.homeDirectory, fixture.paths.codexHome)).toBe("disabled");
    const plan = createAgentSetupPlan(fixture.options);
    expect(allConflicts(plan)).toEqual([]);
    expect(applyAgentSetupPlan(plan).applied).toBe(true);
    expect(existsSync(fixture.paths.codexHooks)).toBe(false);
    const manifest = readJson(fixture.paths.manifest);
    const componentIds = (manifest.components as Array<{ id: string }>).map((component) => component.id);
    expect(componentIds).not.toContain("codexStopHook");
    expect(componentIds).not.toContain("codexPostToolUseHook");
    expect(componentIds).not.toContain("codexUserPromptSubmitHook");
    expect(componentIds).not.toContain("codexPreToolUseHook");
  });

  it.each([
    ["true", "enabled"],
    ["false", "disabled"],
  ])("reads [features].hooks = %s past array tables and quoted headers containing brackets", (value, expected) => {
    const fixture = createFixture();
    mkdirSync(dirname(fixture.paths.codexConfig), { recursive: true });
    writeFileSync(
      fixture.paths.codexConfig,
      [
        "[features]",
        `hooks = ${value}`,
        '[hooks.state."fixture@bundled:plugin.json#hooks[0]:stop:0:0"]',
        'trusted_hash = "sha256:fixture"',
        "[[skills.config]]",
        "path = 'C:\\fixture\\SKILL.md'",
        "enabled = false",
        "",
      ].join("\n"),
    );

    expect(inspectCodexHooksFeature(fixture.options.homeDirectory, fixture.paths.codexHome)).toBe(expected);
    expect(createAgentSetupPlan(fixture.options).actions.some((action) => action.includes("無法安全判斷"))).toBe(false);
  });

  it("leaves config.toml alone when Codex added tool approvals and keys inside or after the registration", () => {
    const fixture = createFixture();
    expect(applyAgentSetupPlan(createAgentSetupPlan(fixture.options)).applied).toBe(true);
    const installed = readFileSync(fixture.paths.codexConfig, "utf8");
    const approval = '[mcp_servers.work-intelligence.tools.work_write_overwrite]\napproval_mode = "approve"\n';
    const edited = installed.replace(
      "[mcp_servers.work-intelligence]\n",
      "[mcp_servers.work-intelligence]\nstartup_timeout_sec = 20.0\n",
    );
    writeFileSync(fixture.paths.codexConfig, `${edited}\n${approval}`);

    const plan = createAgentSetupPlan(fixture.options);
    expect(allConflicts(plan)).toEqual([]);
    expect(plan.mutations.some((mutation) => mutation.path === fixture.paths.codexConfig)).toBe(false);
  });

  it("still refuses a registration whose owned command was edited, and names the key", () => {
    const fixture = createFixture();
    expect(applyAgentSetupPlan(createAgentSetupPlan(fixture.options)).applied).toBe(true);
    const installed = readFileSync(fixture.paths.codexConfig, "utf8");
    writeFileSync(fixture.paths.codexConfig, installed.replace('command = "node"', 'command = "fixture-node"'));

    const plan = createAgentSetupPlan(fixture.options);
    expect(unitConflicts(plan)).toContain(
      "Codex config.toml 的 mcp_servers.work-intelligence.command 已在設定後被修改；保留且拒絕覆寫。",
    );
    expect(writtenUnits(plan)).toEqual([]);
    expect(applyAgentSetupPlan(plan).applied).toBe(true);
  });

  it("keeps canonical Codex skill in home with custom legacy Codex and Claude config roots", () => {
    const fixture = createFixture();
    const codexHomeDirectory = join(fixture.temporaryRoot, "custom-codex-root");
    const claudeConfigDirectory = join(fixture.temporaryRoot, "custom-claude-root");
    const options = { ...fixture.options, codexHomeDirectory, claudeConfigDirectory };
    const plan = createAgentSetupPlan(options);

    expect(allConflicts(plan)).toEqual([]);
    expect(applyAgentSetupPlan(plan).applied).toBe(true);
    expect(existsSync(join(codexHomeDirectory, "config.toml"))).toBe(true);
    expect(existsSync(join(codexHomeDirectory, "skills", "work-intelligence", "SKILL.md"))).toBe(true);
    expect(existsSync(fixture.paths.codexSkill)).toBe(true);
    expect(existsSync(fixture.paths.codexLegacySkill)).toBe(false);
    expect(existsSync(join(claudeConfigDirectory, "settings.json"))).toBe(true);
    expect(existsSync(join(claudeConfigDirectory, "skills", "work-intelligence", "SKILL.md"))).toBe(true);
    expect(existsSync(join(claudeConfigDirectory, ".claude.json"))).toBe(true);
    expect(existsSync(fixture.paths.claudeJson)).toBe(false);
    expect(existsSync(join(fixture.options.homeDirectory, ".codex"))).toBe(false);
    expect(existsSync(join(fixture.options.homeDirectory, ".claude"))).toBe(false);
    expect(
      inspectAgentSkillCopies(
        fixture.options.homeDirectory,
        fixture.options.repositoryRoot,
        codexHomeDirectory,
        claudeConfigDirectory,
      ).map((item) => [item.componentId, item.state]),
    ).toEqual([
      ["codexSkill", "current"],
      ["codexLegacySkill", "current"],
      ["claudeSkill", "current"],
    ]);
  });

  it("writes nothing under config roots other than the recorded ones", () => {
    const fixture = createFixture();
    const codexHomeDirectory = join(fixture.temporaryRoot, "original-codex-root");
    const claudeConfigDirectory = join(fixture.temporaryRoot, "original-claude-root");
    const originalOptions = { ...fixture.options, codexHomeDirectory, claudeConfigDirectory };
    const originalPlan = createAgentSetupPlan(originalOptions);
    expect(allConflicts(originalPlan)).toEqual([]);
    expect(applyAgentSetupPlan(originalPlan).applied).toBe(true);
    const manifestBytes = readFileSync(fixture.paths.manifest);

    const changedOptions = {
      ...fixture.options,
      codexHomeDirectory: join(fixture.temporaryRoot, "changed-codex-root"),
      claudeConfigDirectory: join(fixture.temporaryRoot, "changed-claude-root"),
    };
    const changedPlan = createAgentSetupPlan(changedOptions);

    expect(changedPlan.conflicts).toEqual([]);
    expect(changedPlan.units.every((unit) => unit.conflicts.join().includes("這次不寫入"))).toBe(true);
    expect(changedPlan.mutations).toEqual([]);
    applyAgentSetupPlan(changedPlan);
    expect(readFileSync(fixture.paths.manifest)).toEqual(manifestBytes);
    expect(existsSync(join(changedOptions.codexHomeDirectory, "config.toml"))).toBe(false);
    expect(existsSync(join(changedOptions.claudeConfigDirectory, "settings.json"))).toBe(false);
  });

  it("uninstalls custom-root settings from their recorded locations when invoked with default roots", () => {
    const fixture = createFixture();
    const codexHomeDirectory = join(fixture.temporaryRoot, "recorded-codex-root");
    const claudeConfigDirectory = join(fixture.temporaryRoot, "recorded-claude-root");
    const installPlan = createAgentSetupPlan({ ...fixture.options, codexHomeDirectory, claudeConfigDirectory });
    expect(allConflicts(installPlan)).toEqual([]);
    expect(applyAgentSetupPlan(installPlan).applied).toBe(true);

    const uninstallPlan = createAgentSetupPlan(fixture.options, "uninstall");
    expect(allConflicts(uninstallPlan)).toEqual([]);
    expect(uninstallPlan.mutations.map((mutation) => mutation.path)).toContain(join(codexHomeDirectory, "config.toml"));
    expect(uninstallPlan.mutations.map((mutation) => mutation.path)).toContain(join(codexHomeDirectory, "hooks.json"));
    expect(uninstallPlan.mutations.map((mutation) => mutation.path)).toContain(
      join(codexHomeDirectory, "skills", "work-intelligence", "SKILL.md"),
    );
    expect(uninstallPlan.mutations.map((mutation) => mutation.path)).toContain(
      join(claudeConfigDirectory, "settings.json"),
    );
    expect(uninstallPlan.mutations.map((mutation) => mutation.path)).toContain(
      join(claudeConfigDirectory, "skills", "work-intelligence", "SKILL.md"),
    );
    expect(applyAgentSetupPlan(uninstallPlan).applied).toBe(true);
    expect(readFileSync(join(codexHomeDirectory, "config.toml"), "utf8")).not.toContain(
      "mcp_servers.work-intelligence",
    );
    expect(readFileSync(join(codexHomeDirectory, "hooks.json"), "utf8")).not.toContain("codex-finalize-reminder.js");
    expect(existsSync(join(codexHomeDirectory, "skills", "work-intelligence", "SKILL.md"))).toBe(false);
    expect(readFileSync(join(claudeConfigDirectory, "settings.json"), "utf8")).not.toContain("finalize-reminder.js");
    expect(existsSync(join(claudeConfigDirectory, "skills", "work-intelligence", "SKILL.md"))).toBe(false);
    expect(existsSync(join(fixture.options.homeDirectory, ".codex"))).toBe(false);
    expect(existsSync(join(fixture.options.homeDirectory, ".claude"))).toBe(false);
    expect(existsSync(fixture.paths.manifest)).toBe(false);
  });

  it("rejects a plan if a target changed after preview before creating backups", () => {
    const fixture = createFixture();
    const plan = createAgentSetupPlan(fixture.options);
    const changedTarget = plan.mutations[0]?.path;
    if (!changedTarget) throw new Error("The preview did not stage the skill copy.");
    mkdirSync(dirname(changedTarget), { recursive: true });
    writeFileSync(changedTarget, "created after preview\n");

    const result = applyAgentSetupPlan(plan);
    expect(result.applied).toBe(false);
    expect(result.conflicts.join(" ")).toContain("預覽後已變更");
    expect(readFileSync(changedTarget, "utf8")).toBe("created after preview\n");
    expect(plan.mutations.every((mutation) => !mutation.backupPath || !existsSync(mutation.backupPath))).toBe(true);
    expect(existsSync(fixture.paths.manifest)).toBe(false);
    expect(existsSync(fixture.paths.codexConfig)).toBe(false);
  });

  it("rolls back a failed install to the original bytes and succeeds on a fresh retry", () => {
    const fixture = createFixture();
    const originalFiles = fixture.seedUserConfig();
    const firstPlan = createAgentSetupPlan(fixture.options);
    const failingPath = fixture.paths.codexHooks;
    expect(firstPlan.mutations.some((mutation) => mutation.path === failingPath)).toBe(true);

    const failed = applyAgentSetupPlan(firstPlan, {
      beforeWrite: (mutation) => {
        if (mutation.path === failingPath) throw new Error("injected setup write failure");
      },
    });
    expect(failed.applied).toBe(false);
    expect(failed.error).toContain("injected setup write failure");
    for (const [path, original] of originalFiles) expect(readFileSync(path)).toEqual(original);
    expect(existsSync(fixture.paths.codexSkill)).toBe(false);
    expect(existsSync(fixture.paths.codexLegacySkill)).toBe(false);
    expect(existsSync(fixture.paths.claudeSkill)).toBe(false);
    expect(existsSync(fixture.paths.manifest)).toBe(false);
    for (const mutation of firstPlan.mutations) {
      if (!mutation.backupPath) continue;
      expect(existsSync(mutation.backupPath)).toBe(false);
    }

    const retryPlan = createAgentSetupPlan(fixture.options);
    expect(allConflicts(retryPlan)).toEqual([]);
    expect(applyAgentSetupPlan(retryPlan).applied).toBe(true);
    expect(existsSync(fixture.paths.manifest)).toBe(true);
  });

  it("preserves later user settings through uninstall and retry after an injected failure", () => {
    const fixture = createFixture();
    fixture.seedUserConfig();
    install(fixture);

    const claudeJson = readJson(fixture.paths.claudeJson);
    object(claudeJson.mcpServers).added_later = { command: "node", args: ["later-server.js"] };
    writeJson(fixture.paths.claudeJson, claudeJson);
    const claudeSettings = readJson(fixture.paths.claudeSettings);
    object(claudeSettings.hooks).AddedLater = [{ hooks: [{ type: "command", command: "node later-claude.js" }] }];
    writeJson(fixture.paths.claudeSettings, claudeSettings);
    const codexHooks = readJson(fixture.paths.codexHooks);
    object(codexHooks.hooks).AddedLater = [{ hooks: [{ type: "command", command: "node later-codex.js" }] }];
    writeJson(fixture.paths.codexHooks, codexHooks);
    writeFileSync(
      fixture.paths.codexConfig,
      readFileSync(fixture.paths.codexConfig, "utf8") + '\n[ui]\ntheme = "dark"\n',
    );

    const installedSnapshot = new Map(
      [
        fixture.paths.codexConfig,
        fixture.paths.codexHooks,
        fixture.paths.claudeJson,
        fixture.paths.claudeSettings,
        fixture.paths.manifest,
      ].map((path) => [path, readFileSync(path)]),
    );
    const uninstallPlan = createAgentSetupPlan(fixture.options, "uninstall");
    expect(allConflicts(uninstallPlan)).toEqual([]);
    const failed = applyAgentSetupPlan(uninstallPlan, {
      beforeWrite: (mutation) => {
        if (mutation.path === fixture.paths.manifest) throw new Error("injected uninstall write failure");
      },
    });
    expect(failed.applied).toBe(false);
    expect(failed.error).toContain("injected uninstall write failure");
    for (const [path, bytes] of installedSnapshot) expect(readFileSync(path)).toEqual(bytes);

    const retryPlan = createAgentSetupPlan(fixture.options, "uninstall");
    expect(allConflicts(retryPlan)).toEqual([]);
    expect(applyAgentSetupPlan(retryPlan).applied).toBe(true);
    expect(existsSync(fixture.paths.manifest)).toBe(false);
    expect(existsSync(fixture.paths.codexSkill)).toBe(false);
    expect(existsSync(fixture.paths.codexLegacySkill)).toBe(false);
    expect(existsSync(fixture.paths.claudeSkill)).toBe(false);
    expect(readFileSync(fixture.paths.codexConfig, "utf8")).toContain('[ui]\ntheme = "dark"');
    expect(readFileSync(fixture.paths.codexConfig, "utf8")).not.toContain("[mcp_servers.work-intelligence]");

    const finalClaudeJson = readJson(fixture.paths.claudeJson);
    expect(object(finalClaudeJson.mcpServers).existing).toBeDefined();
    expect(object(finalClaudeJson.mcpServers).added_later).toEqual({ command: "node", args: ["later-server.js"] });
    expect(object(finalClaudeJson.mcpServers)["work-intelligence"]).toBeUndefined();
    const finalClaudeSettings = readJson(fixture.paths.claudeSettings);
    expect(object(finalClaudeSettings.hooks).Stop as unknown[]).toHaveLength(1);
    expect(object(finalClaudeSettings.hooks).AddedLater).toBeDefined();
    const finalCodexHooks = readJson(fixture.paths.codexHooks);
    expect(object(finalCodexHooks.hooks).Stop as unknown[]).toHaveLength(1);
    expect(object(finalCodexHooks.hooks).AddedLater).toBeDefined();

    const reinstallPlan = createAgentSetupPlan(fixture.options);
    expect(allConflicts(reinstallPlan)).toEqual([]);
    expect(applyAgentSetupPlan(reinstallPlan).applied).toBe(true);
    expect(existsSync(fixture.paths.manifest)).toBe(true);
    expect(object(readJson(fixture.paths.claudeJson).mcpServers)["work-intelligence"]).toBeDefined();
    expect(object(readJson(fixture.paths.claudeJson).mcpServers).added_later).toBeDefined();
    expect(object(readJson(fixture.paths.codexHooks).hooks).AddedLater).toBeDefined();
  });

  it("maps a version-one Codex skill ownership record to the legacy path during uninstall", () => {
    const fixture = createFixture();
    const sourceSkill = readFileSync(
      join(fixture.options.repositoryRoot, ".agents", "skills", "work-intelligence", "SKILL.md"),
    );
    const canonicalUserSkill = Buffer.from("# A separately managed canonical skill\n", "utf8");
    mkdirSync(dirname(fixture.paths.codexLegacySkill), { recursive: true });
    mkdirSync(dirname(fixture.paths.codexSkill), { recursive: true });
    writeFileSync(fixture.paths.codexLegacySkill, sourceSkill);
    writeFileSync(fixture.paths.codexSkill, canonicalUserSkill);
    writeJson(fixture.paths.manifest, {
      version: 1,
      codexHomeDirectory: fixture.paths.codexHome,
      claudeConfigDirectory: fixture.paths.claudeConfig,
      components: [{ id: "codexSkill", kind: "file", expected: sha256(sourceSkill) }],
    });

    const plan = createAgentSetupPlan(fixture.options, "uninstall");
    expect(allConflicts(plan)).toEqual([]);
    expect(plan.mutations.map((mutation) => mutation.path)).toContain(fixture.paths.codexLegacySkill);
    expect(plan.mutations.map((mutation) => mutation.path)).not.toContain(fixture.paths.codexSkill);
    expect(applyAgentSetupPlan(plan).applied).toBe(true);
    expect(existsSync(fixture.paths.codexLegacySkill)).toBe(false);
    expect(readFileSync(fixture.paths.codexSkill)).toEqual(canonicalUserSkill);
    expect(existsSync(fixture.paths.manifest)).toBe(false);
  });

  it("refuses to uninstall a modified managed hook under an apostrophe repo path", () => {
    const fixture = createFixture();
    install(fixture);
    const codexHooks = readJson(fixture.paths.codexHooks);
    const stopHooks = object(codexHooks.hooks).Stop as Array<Record<string, unknown>>;
    const workIntelligenceHook = stopHooks.find((entry) =>
      JSON.stringify(entry).includes("codex-finalize-reminder.js"),
    );
    if (!workIntelligenceHook) throw new Error("The installed Codex Stop hook is missing.");
    workIntelligenceHook.timeout = 1;
    writeJson(fixture.paths.codexHooks, codexHooks);
    const changedBytes = readFileSync(fixture.paths.codexHooks);
    const manifestBytes = readFileSync(fixture.paths.manifest);

    const plan = createAgentSetupPlan(fixture.options, "uninstall");
    expect(unitConflicts(plan).some((conflict) => conflict.includes("修改"))).toBe(true);
    expect(writtenUnits(plan)).toEqual(["codexSkill", "codexLegacySkill", "claudeSkill", "claude-code"]);
    expect(applyAgentSetupPlan(plan).applied).toBe(true);
    expect(readFileSync(fixture.paths.codexHooks)).toEqual(changedBytes);
    const codexUnit = /^codex(?!.*Skill)/;
    expect(recordEntries(readFileSync(fixture.paths.manifest, "utf8"), codexUnit)).toEqual(
      recordEntries(manifestBytes.toString("utf8"), codexUnit),
    );
  });

  it("refuses to uninstall a modified managed hook under an ordinary spaced repo path", () => {
    const fixture = createFixture("repo with spaces");
    install(fixture);
    const codexHooks = readJson(fixture.paths.codexHooks);
    const stopHooks = object(codexHooks.hooks).Stop as Array<Record<string, unknown>>;
    const workIntelligenceHook = stopHooks.find((entry) =>
      JSON.stringify(entry).includes("codex-finalize-reminder.js"),
    );
    if (!workIntelligenceHook) throw new Error("The installed Codex Stop hook is missing.");
    workIntelligenceHook.timeout = 1;
    writeJson(fixture.paths.codexHooks, codexHooks);
    const changedBytes = readFileSync(fixture.paths.codexHooks);
    const manifestBytes = readFileSync(fixture.paths.manifest);

    const plan = createAgentSetupPlan(fixture.options, "uninstall");
    expect(unitConflicts(plan).some((conflict) => conflict.includes("修改"))).toBe(true);
    expect(writtenUnits(plan)).toEqual(["codexSkill", "codexLegacySkill", "claudeSkill", "claude-code"]);
    expect(applyAgentSetupPlan(plan).applied).toBe(true);
    expect(readFileSync(fixture.paths.codexHooks)).toEqual(changedBytes);
    const codexUnit = /^codex(?!.*Skill)/;
    expect(recordEntries(readFileSync(fixture.paths.manifest, "utf8"), codexUnit)).toEqual(
      recordEntries(manifestBytes.toString("utf8"), codexUnit),
    );
  });

  it("does not duplicate a changed hook after the repository moves", () => {
    const fixture = createFixture("original repo");
    install(fixture);
    const hooks = readJson(fixture.paths.codexHooks);
    const stopHooks = object(hooks.hooks).Stop as Array<Record<string, unknown>>;
    const workIntelligenceHook = stopHooks.find((entry) =>
      JSON.stringify(entry).includes("codex-finalize-reminder.js"),
    );
    if (!workIntelligenceHook) throw new Error("The installed Codex Stop hook is missing.");
    workIntelligenceHook.timeout = 1;
    writeJson(fixture.paths.codexHooks, hooks);

    const movedRepository = join(fixture.temporaryRoot, "moved repo");
    mkdirSync(join(movedRepository, ".agents", "skills", "work-intelligence"), { recursive: true });
    mkdirSync(join(movedRepository, "apps", "mcp", "dist"), { recursive: true });
    writeFileSync(
      join(movedRepository, ".agents", "skills", "work-intelligence", "SKILL.md"),
      readFileSync(join(fixture.options.repositoryRoot, ".agents", "skills", "work-intelligence", "SKILL.md")),
    );
    for (const filename of ["index.js", "launcher.js", "finalize-reminder.js", "codex-finalize-reminder.js"]) {
      writeFileSync(
        join(movedRepository, "apps", "mcp", "dist", filename),
        readFileSync(join(fixture.options.repositoryRoot, "apps", "mcp", "dist", filename)),
      );
    }
    const changedHooks = readFileSync(fixture.paths.codexHooks);
    const manifest = readFileSync(fixture.paths.manifest);
    const movedPlan = createAgentSetupPlan({ ...fixture.options, repositoryRoot: movedRepository });

    expect(unitConflicts(movedPlan).length).toBeGreaterThan(0);
    expect(writtenUnits(movedPlan)).toEqual(["claude-code"]);
    expect(applyAgentSetupPlan(movedPlan).applied).toBe(true);
    expect(readFileSync(fixture.paths.codexHooks)).toEqual(changedHooks);
    const codexUnit = /^codex(?!.*Skill)/;
    expect(recordEntries(readFileSync(fixture.paths.manifest, "utf8"), codexUnit)).toEqual(
      recordEntries(manifest.toString("utf8"), codexUnit),
    );
  });

  it("quotes POSIX paths with spaces and apostrophes and Windows paths with spaces", () => {
    const posixPath = "/tmp/Work Log O'Brien/apps/mcp/dist/finalize-reminder.js";
    expect(commandForAgentHook(posixPath, "linux")).toBe(
      "node '/tmp/Work Log O'\\''Brien/apps/mcp/dist/finalize-reminder.js'",
    );

    const windowsPath = "C:\\Users\\Dev User\\Work Log.Ai\\apps\\mcp\\dist\\codex-finalize-reminder.js";
    expect(commandForAgentHook(windowsPath, "win32")).toBe(`node "${windowsPath}"`);
  });

  it("executes only the generated command against a harmless stub script with special path characters", () => {
    const fixture = createFixture();
    const scriptPath = join(fixture.options.repositoryRoot, "apps", "mcp", "dist", "finalize-reminder.js");
    writeFileSync(scriptPath, 'process.stdout.write("agent setup fixture marker");\n');
    const command = commandForAgentHook(scriptPath, process.platform);
    const result =
      process.platform === "win32"
        ? spawnSync("cmd.exe", ["/d", "/s", "/c", command], {
            cwd: tmpdir(),
            encoding: "utf8",
            timeout: 15_000,
            windowsVerbatimArguments: true,
          })
        : spawnSync("/bin/sh", ["-c", command], {
            cwd: tmpdir(),
            encoding: "utf8",
            timeout: 15_000,
          });

    expect(result.error).toBeUndefined();
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toBe("agent setup fixture marker");
  });
});
