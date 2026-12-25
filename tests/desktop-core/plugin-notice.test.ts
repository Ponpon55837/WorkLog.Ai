import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  agentPluginNotice,
  agentsResultMessage,
  InMemoryOperationJournalStore,
  launcherShimPath,
  OperationCoordinator,
  OperationJournal,
  setupMessages,
  type SetupAgentId,
  type ShellLocale,
} from "../../packages/desktop-core/dist/index.js";
import { applyAgentSetupPlan, createAgentSetupPlan } from "../../packages/agent-setup/dist/index.js";
import { createAgentsPage, type AgentsPage } from "../../apps/desktop/src/main/agents.js";
import { collectDoctorFindings } from "../../apps/server/src/doctor-core.js";
import type { UserServiceStatus } from "../../packages/core/src/index.js";

/**
 * notice = f(an enabled plugin key exists, the App's or setup's configuration exists). The words are written out here, so
 * that the card, the preview and pnpm check are each held to them and not to one another.
 */
const KEY = "work-intelligence@worklog-ai";
const SECOND_KEY = "work-intelligence@another";
const AGENTS = {
  "claude-code": { name: "Claude Code", remove: "claude plugin uninstall", trust: "" },
  codex: { name: "Codex", remove: "codex plugin remove", trust: "換過去後，請在 Codex 執行 /hooks 信任一次。" },
} as const;

let root: string;
let home: string;
let runtimeRoot: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "wi-plugin-"));
  home = join(root, "home");
  runtimeRoot = join(root, "runtime");
  mkdirSync(join(home, ".codex"), { recursive: true });
  mkdirSync(join(runtimeRoot, "bin"), { recursive: true });
  writeFileSync(launcherShimPath(runtimeRoot, process.platform), "#!/bin/sh\n", { mode: 0o755 });
  for (const [name, value] of [
    ["HOME", home],
    ["USERPROFILE", home],
    ["CODEX_HOME", ""],
    ["CLAUDE_CONFIG_DIR", ""],
    ["WORK_INTELLIGENCE_CONFIG_DIR", join(root, "config")],
  ] as const) {
    vi.stubEnv(name, value);
  }
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

function isolatedUserServiceStatus(home: string): UserServiceStatus {
  return {
    supported: false,
    state: "unsupported",
    manager: null,
    enabled: false,
    running: false,
    configPath: join(home, "service", "work-intelligence.conf"),
    databasePath: join(home, "data", "work-intelligence.sqlite"),
    backupDirectory: join(home, "data", "backups"),
    logPath: join(home, "logs", "server.log"),
  };
}

function newPage(locale: ShellLocale = "zh-TW"): AgentsPage {
  const skill = join(root, "SKILL.md");
  writeFileSync(skill, "# skill\n");
  return createAgentsPage({
    state: { databasePath: () => null, locale, owner: "none" } as never,
    coordinator: new OperationCoordinator(new OperationJournal(new InMemoryOperationJournalStore())),
    paths: { runtimeRoot },
    skillSourcePath: skill,
    log: () => undefined,
    offerDatabase: async () => undefined,
  });
}

/** The one file that says which plugins an Agent has. */
function pluginFile(agent: SetupAgentId): string {
  return agent === "codex" ? join(home, ".codex", "config.toml") : join(home, ".claude", "settings.json");
}

function setPlugins(agent: SetupAgentId, keys: readonly string[], enabled = true): void {
  const file = pluginFile(agent);
  mkdirSync(dirname(file), { recursive: true });
  const existing = existsSync(file) ? readFileSync(file, "utf8") : "";
  if (agent === "codex") {
    const tables = keys.map((key) => `\n[plugins."${key}"]\nenabled = ${enabled}\n`).join("");
    writeFileSync(file, existing + tables);
    return;
  }
  const settings = JSON.parse(existing || "{}") as Record<string, unknown>;
  settings.enabledPlugins = Object.fromEntries(keys.map((key) => [key, enabled]));
  writeFileSync(file, `${JSON.stringify(settings, null, 2)}\n`);
}

/** The plugin's own part of the file, whatever else is written around it. */
function pluginState(agent: SetupAgentId): string {
  const text = existsSync(pluginFile(agent)) ? readFileSync(pluginFile(agent), "utf8") : "";
  if (agent === "codex") return (text.match(/\[plugins\.[^\n]*\n[^\n]*\n/g) ?? []).join("");
  return JSON.stringify((JSON.parse(text || "{}") as Record<string, unknown>).enabledPlugins ?? null);
}

async function setUpWithTheApp(agent: SetupAgentId): Promise<void> {
  const page = newPage();
  await page.preview(false, [agent]);
  expect((await page.apply(page.snapshot().preview!.id)).ok).toBe(true);
}

async function doctor(agent: SetupAgentId) {
  const findings = await collectDoctorFindings({
    homeDirectory: home,
    userServiceStatus: isolatedUserServiceStatus(home),
    repositoryRoot: root,
    language: "zh-TW",
    environment: {
      HOME: home,
      WORK_INTELLIGENCE_DB: join(home, "synthetic.sqlite"),
      WORK_INTELLIGENCE_PORT: "65532",
    },
  });
  return findings.find((finding) => finding.title === `${AGENTS[agent].name} plugin`);
}

async function surfaces(agent: SetupAgentId) {
  const page = newPage();
  const card = page.snapshot().cards.find((entry) => entry.id === agent)!;
  await page.preview(false, [agent]);
  const preview = page.snapshot().preview!;
  return {
    card: agentPluginNotice(card, setupMessages("zh-TW")),
    preview: preview.notes ?? [],
    files: preview.files.map((file) => file.display),
    doctor: await doctor(agent),
    apply: () => page.apply(preview.id),
  };
}

describe.each(["claude-code", "codex"] as const)("the discontinued plugin of %s", (agent) => {
  const { name, remove, trust } = AGENTS[agent];
  const command = `${remove} ${KEY}`;
  const extra = trust ? [trust] : [];

  it("plugin only: says to remove it and writes nothing for that Agent", async () => {
    setPlugins(agent, [KEY]);
    const before = readFileSync(pluginFile(agent));
    const seen = await surfaces(agent);

    expect(seen.card).toEqual([
      `Work Intelligence 已停止提供 plugin，舊 plugin 不會再更新。請在終端機執行 ${command}，再回到這裡按「預覽變更」與「套用變更」。App 不會改動你的 plugin。`,
      ...extra,
    ]);
    expect(seen.preview).toEqual([
      `${name} 仍啟用已停止提供的 plugin，這次不寫入它的設定。請先執行 ${command}，再重新預覽。`,
      ...extra,
    ]);
    expect(seen.files).toEqual([]);
    expect(seen.doctor).toMatchObject({
      severity: "warning",
      detail: "已啟用的 work-intelligence plugin 已停止提供。無法確認它的 MCP、skill 與 hook 是否還能載入。",
      recommendation: `執行 ${command}，再用桌面 App 或 pnpm setup:agents 設定。${trust}`,
    });
    await seen.apply();
    expect(readFileSync(pluginFile(agent))).toEqual(before);
  });

  it("plugin and the App's settings: says to remove the plugin and keep the settings", async () => {
    await setUpWithTheApp(agent);
    setPlugins(agent, [KEY]);
    const before = readFileSync(pluginFile(agent));
    const seen = await surfaces(agent);

    expect(seen.card).toEqual([
      `plugin 與 App 的設定同時存在，工具或提醒會重複。plugin 已停止提供，請執行 ${command}；App 的設定保留，不必重做。`,
      ...extra,
    ]);
    expect(seen.preview).toEqual([`不需要變更 App 的設定；只要移除 plugin：${command}`, ...extra]);
    expect(seen.files).toEqual([]);
    expect(seen.doctor).toMatchObject({
      severity: "warning",
      detail: "plugin 與全域設定重複。",
      recommendation: `請移除 plugin（${command}），保留全域設定。${trust}`,
    });
    await seen.apply();
    expect(readFileSync(pluginFile(agent))).toEqual(before);
  });

  it.each([
    ["the App's settings alone", true],
    ["neither", false],
  ])("%s: says nothing about a plugin, a disabled one included", async (_name, configured) => {
    if (configured) await setUpWithTheApp(agent);
    setPlugins(agent, [KEY], false);
    const before = pluginState(agent);
    const seen = await surfaces(agent);

    expect(seen.card).toEqual([]);
    expect(seen.preview).toEqual([]);
    expect(seen.doctor).toBeUndefined();
    await seen.apply();
    expect(pluginState(agent)).toBe(before);
  });

  it("gives one command for each enabled key, taken from the configuration", async () => {
    setPlugins(agent, [KEY, SECOND_KEY]);
    const seen = await surfaces(agent);
    const commands = `\n${remove} ${KEY}\n${remove} ${SECOND_KEY}\n`;

    expect(seen.card[0]).toContain(`請在終端機執行 ${commands}，`);
    expect(seen.preview[0]).toContain(commands);
    expect(seen.doctor?.recommendation).toContain(commands);
  });
});

describe("settings the last setup wrote in another folder", () => {
  it("are named in the same words by the card, the preview and pnpm check before anything is pressed", async () => {
    await setUpWithTheApp("claude-code");
    const custom = join(root, "custom");
    vi.stubEnv("CLAUDE_CONFIG_DIR", custom);
    const sentence =
      `上次設定 Claude Code 時寫在 ~/.claude，Claude Code 現在讀的是 ${custom}，所以這次不寫入 Claude Code 的設定。` +
      "請先按「移除 Agent 設定」（或執行 pnpm setup:agents --uninstall），再按一次預覽。";

    const page = newPage();
    const card = page.snapshot().cards.find((entry) => entry.id === "claude-code")!;
    expect(card.movedNotice).toBe(sentence);
    await page.preview(false, ["claude-code"]);
    expect(page.snapshot().preview!.kept.flatMap((unit) => unit.reasons)).toEqual([sentence, sentence]);
    const findings = await collectDoctorFindings({
      homeDirectory: home,
      userServiceStatus: isolatedUserServiceStatus(home),
      repositoryRoot: root,
      language: "zh-TW",
      environment: { HOME: home, CLAUDE_CONFIG_DIR: custom, WORK_INTELLIGENCE_PORT: "65532" },
    });
    expect(findings.find((finding) => finding.title === "Claude Code 設定位置")).toMatchObject({
      severity: "warning",
      detail: sentence,
    });
  });

  it("say why the last change cannot be undone", async () => {
    await setUpWithTheApp("claude-code");
    const page = newPage();
    await page.previewRemove();
    expect((await page.apply(page.snapshot().preview!.id)).ok).toBe(true);
    // A terminal setup for another folder, which keeps no journal of its own.
    const plan = createAgentSetupPlan({
      homeDirectory: home,
      claudeConfigDirectory: join(root, "custom"),
      repositoryRoot: root,
      language: "zh-TW",
      target: {
        kind: "launcher",
        shimPath: launcherShimPath(runtimeRoot, process.platform),
        skillSourcePath: join(root, "SKILL.md"),
      },
      agents: ["claude-code"],
    });
    expect(applyAgentSetupPlan(plan).applied).toBe(true);

    const undone = await newPage().undo();

    expect(undone).toMatchObject({ ok: false, errorCode: "location-moved" });
    expect(agentsResultMessage(undone.state!.result, "zh-TW")).toBe(
      "上次變更之後，設定已經換到另一個資料夾，無法復原。要拿掉設定，請按「移除 Agent 設定」。",
    );
  });
});
