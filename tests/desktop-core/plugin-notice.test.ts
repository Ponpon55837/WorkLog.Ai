import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  agentsResultMessage,
  InMemoryOperationJournalStore,
  launcherShimPath,
  OperationCoordinator,
  OperationJournal,
  type SetupAgentId,
  type ShellLocale,
} from "../../packages/desktop-core/dist/index.js";
import {
  applyAgentSetupPlan,
  createAgentSetupPlan,
  inspectAgentRegistrations,
} from "../../packages/agent-setup/dist/index.js";
import { createAgentsPage, type AgentsPage } from "../../apps/desktop/src/main/agents.js";
import { collectDoctorFindings } from "../../apps/server/src/doctor-core.js";
import type { UserServiceStatus } from "../../packages/core/src/index.js";

/**
 * notice = f(an enabled plugin key exists, the App's or setup's configuration exists). The words are written out here, so
 * that the card, the preview and pnpm check are each held to them and not to one another.
 */
const KEY = "work-intelligence@worklog-ai";
const SECOND_KEY = "work-intelligence@another";
const TWICE = "plugin 和 App 的設定同時存在，工具或提醒會重複。";
const stopped = (commands: string) =>
  `Work Intelligence 已停止提供 plugin，舊 plugin 不會再更新。請在終端機執行 ${commands}，再回到這裡按一次「預覽變更」，照預覽的內容套用。App 不會改動你的 plugin。`;
const notFound = (commands: string) => `如果終端機說找不到這個 plugin，改執行 ${commands}。`;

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
    removePlugins(agent);
    const tables = keys.map((key) => `\n[plugins."${key}"]\nenabled = ${enabled}\n`).join("");
    writeFileSync(file, (existsSync(file) ? readFileSync(file, "utf8") : "") + tables);
    return;
  }
  const settings = JSON.parse(existing || "{}") as Record<string, unknown>;
  settings.enabledPlugins = Object.fromEntries(keys.map((key) => [key, enabled]));
  writeFileSync(file, `${JSON.stringify(settings, null, 2)}\n`);
}

function removePlugins(agent: SetupAgentId): void {
  const file = pluginFile(agent);
  if (!existsSync(file)) return;
  const text = readFileSync(file, "utf8");
  if (agent === "codex") {
    writeFileSync(file, text.replace(/\n\[plugins\.[^\n]*\n[^\n]*\n/g, ""));
    return;
  }
  const settings = JSON.parse(text) as Record<string, unknown>;
  delete settings.enabledPlugins;
  writeFileSync(file, `${JSON.stringify(settings, null, 2)}\n`);
}

function writeHandWrittenMcp(agent: SetupAgentId): void {
  const server = { command: launcherShimPath(runtimeRoot, process.platform), args: ["mcp"] };
  if (agent === "codex") {
    writeFileSync(
      pluginFile(agent),
      `[mcp_servers.work-intelligence]\ncommand = ${JSON.stringify(server.command)}\nargs = ["mcp"]\n`,
    );
    return;
  }
  writeFileSync(join(home, ".claude.json"), `${JSON.stringify({ mcpServers: { "work-intelligence": server } })}\n`);
}

/** What the Agent would see: registered servers and finalize Stop hooks, a plugin's own included. */
function toolAndReminderCounts(agent: SetupAgentId): { tools: number; reminders: number } {
  const { registrations } = inspectAgentRegistrations({ homeDirectory: home, repositoryRoot: home });
  const count = (kind: string) => registrations.filter((entry) => entry.agent === agent && entry.kind === kind).length;
  return { tools: count("mcp"), reminders: count("hook") };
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
    card: card.pluginNotice ?? [],
    preview: preview.notes ?? [],
    files: preview.files.map((file) => file.display),
    doctor: await doctor(agent),
    apply: () => page.apply(preview.id),
  };
}

describe.each(["claude-code", "codex"] as const)("the discontinued plugin of %s", (agent) => {
  const { name, remove, trust } = AGENTS[agent];
  const command = `${remove} ${KEY}`;
  const disable = agent === "claude-code" ? [notFound(`claude plugin disable ${KEY}`)] : [];
  const extra = [...disable, ...(trust ? [trust] : [])];

  it("plugin only: says to remove it and writes nothing for that Agent", async () => {
    setPlugins(agent, [KEY]);
    const before = readFileSync(pluginFile(agent));
    const seen = await surfaces(agent);

    expect(seen.card).toEqual([stopped(command), ...extra]);
    expect(seen.preview).toEqual(seen.card);
    expect(seen.files).toEqual([]);
    expect(seen.doctor).toMatchObject({
      severity: "warning",
      detail: "已啟用的 work-intelligence plugin 已停止提供。無法確認它的 MCP、skill 與 hook 是否還能載入。",
      recommendation: `執行 ${command}，再用桌面 App 或 pnpm setup:agents 設定。${disable.join("")}${trust}`,
    });
    await seen.apply();
    expect(readFileSync(pluginFile(agent))).toEqual(before);
  });

  it("plugin and the App's settings: also says that both are in place", async () => {
    await setUpWithTheApp(agent);
    setPlugins(agent, [KEY]);
    const before = readFileSync(pluginFile(agent));
    const seen = await surfaces(agent);

    expect(seen.card).toEqual([TWICE + stopped(command), ...extra]);
    // Both Agents name the same owner of the tools when the App's entry and the plugin are both there.
    expect(
      newPage()
        .snapshot()
        .cards.find((entry) => entry.id === agent)!.mcp,
    ).toBe("desktop-managed");
    expect(seen.preview).toEqual(seen.card);
    expect(seen.files).toEqual([]);
    expect(seen.doctor).toMatchObject({
      severity: "warning",
      detail: "plugin 與全域設定重複。",
      recommendation: `執行 ${command}，再用桌面 App 或 pnpm setup:agents 設定。${disable.join("")}${trust}`,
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

  it("gives one command for each enabled key, and starts no line with the sentence's comma", async () => {
    setPlugins(agent, [KEY, SECOND_KEY]);
    const seen = await surfaces(agent);
    const commands = `\n${remove} ${KEY}\n${remove} ${SECOND_KEY}\n`;

    expect(seen.card[0]).toContain(`請在終端機執行 ${commands}再回到這裡`);
    expect(seen.preview).toEqual(seen.card);
    expect(seen.doctor?.recommendation).toContain(`執行 ${commands}再用桌面 App`);
    for (const line of [...seen.card, seen.doctor!.recommendation!].join("\n").split("\n")) {
      expect(line).not.toMatch(/^[，。,.]/);
    }
  });

  it("gives no command for a key that cannot be pasted into a terminal, and says where to turn it off", async () => {
    setPlugins(agent, ["work-intelligence@a; rm -rf x"]);
    const seen = await surfaces(agent);
    const file = agent === "codex" ? "~/.codex/config.toml" : "~/.claude/settings.json";

    expect(seen.card).toEqual([
      `${name} 仍啟用已停止提供的 plugin，名稱含有不能直接貼到終端機的字元。請打開 ${file}，把它停用，再按一次預覽。`,
      ...(trust ? [trust] : []),
    ]);
    expect(seen.preview).toEqual(seen.card);
    expect(seen.files).toEqual([]);
    expect(seen.doctor?.recommendation).not.toContain("rm -rf");
  });

  it("leaves one set of tools and reminders after doing what the card says, beside a hand-written entry", async () => {
    // Only the MCP entry is there, written by hand: the plugin was providing the reminders.
    writeHandWrittenMcp(agent);
    setPlugins(agent, [KEY]);
    expect((await surfaces(agent)).card[0]).toContain("再回到這裡按一次「預覽變更」");

    removePlugins(agent);
    const page = newPage();
    await page.preview(false, [agent]);
    await page.apply(page.snapshot().preview!.id);

    expect(toolAndReminderCounts(agent)).toEqual({ tools: 1, reminders: 1 });
  });

  it("leaves one set after the plugin is disabled instead, when it cannot be uninstalled", async () => {
    await setUpWithTheApp(agent);
    setPlugins(agent, [KEY]);
    setPlugins(agent, [KEY], false);
    const page = newPage();
    await page.preview(false, [agent]);
    if (page.snapshot().preview!.files.length > 0) await page.apply(page.snapshot().preview!.id);

    expect(toolAndReminderCounts(agent)).toEqual({ tools: 1, reminders: 1 });
    expect((await surfaces(agent)).card).toEqual([]);
  });
});

describe("settings the last setup wrote in another folder", () => {
  it("are named in the same words by the card, the preview and pnpm check before anything is pressed", async () => {
    await setUpWithTheApp("claude-code");
    const custom = join(root, "custom");
    vi.stubEnv("CLAUDE_CONFIG_DIR", custom);
    const sentence =
      `上次設定 Claude Code 時寫在 ~/.claude，這裡看到的是 ${custom}，所以這次不寫入。如果 Claude Code 仍使用 ~/.claude，不用處理；` +
      `確定已改用 ${custom} 時，才按「移除 Agent 設定」，再按一次預覽。`;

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
      recommendation: "確定要移除上次寫入的設定時，執行 pnpm setup:agents --uninstall。",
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
