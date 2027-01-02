import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, sep } from "node:path";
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
import { applyAgentSetupPlan, createAgentSetupPlan } from "../../packages/agent-setup/dist/index.js";
import { createAgentsPage, type AgentsPage } from "../../apps/desktop/src/main/agents.js";
import { collectDoctorFindings } from "../../apps/server/src/doctor-core.js";
import type { UserServiceStatus } from "../../packages/core/src/index.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

let root: string;
let home: string;
let runtimeRoot: string;

beforeEach(() => {
  root = makeTemporaryDirectory("wi-moved-");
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

async function setUpWithTheApp(agent: SetupAgentId): Promise<void> {
  const page = newPage();
  await page.preview(false, [agent]);
  expect((await page.apply(page.snapshot().preview!.id)).ok).toBe(true);
}

describe("settings the last setup wrote in another folder", () => {
  it("are named in the same words by the card, the preview and pnpm check before anything is pressed", async () => {
    await setUpWithTheApp("claude-code");
    const custom = join(root, "custom");
    vi.stubEnv("CLAUDE_CONFIG_DIR", custom);
    const sentence =
      `上次設定 Claude Code 時寫在 ~${sep}.claude，這裡看到的是 ${custom}，所以這次不寫入。如果 Claude Code 仍使用 ~${sep}.claude，不用處理；` +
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
