import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  InMemoryOperationJournalStore,
  OperationCoordinator,
  OperationJournal,
  launcherShimPath,
  type AgentCardView,
} from "../../packages/desktop-core/dist/index.js";
import { createAgentsPage, type AgentsPage } from "../../apps/desktop/src/main/agents.js";
import { agentsResultMessage } from "../../packages/desktop-core/dist/index.js";

const FOREIGN_CODEX = '[mcp_servers.work-intelligence]\ncommand = "someone-else"\n';
const CODEX_UNIT = "Codex 的 MCP 註冊與 hooks";

let root: string;
let home: string;
let runtimeRoot: string;
let codexConfig: string;

function newPage(): AgentsPage {
  const skill = join(root, "SKILL.md");
  writeFileSync(skill, "# skill\n");
  return createAgentsPage({
    state: { databasePath: () => null, locale: "zh-TW", owner: "none" } as never,
    coordinator: new OperationCoordinator(new OperationJournal(new InMemoryOperationJournalStore())),
    paths: { runtimeRoot },
    skillSourcePath: skill,
    log: () => undefined,
    offerDatabase: async () => undefined,
  });
}

function codexCard(page: AgentsPage): AgentCardView | undefined {
  return page.snapshot().cards.find((card) => card.id === "codex");
}

function codexState(page: AgentsPage): string | undefined {
  return codexCard(page)?.state;
}

async function agree(page: AgentsPage, remove = false): Promise<string> {
  await (remove ? page.previewRemove() : page.preview(false));
  return page.snapshot().preview!.id;
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "wi-kept-"));
  home = join(root, "home");
  runtimeRoot = join(root, "runtime");
  codexConfig = join(home, ".codex", "config.toml");
  mkdirSync(join(home, ".codex"), { recursive: true });
  mkdirSync(join(runtimeRoot, "bin"), { recursive: true });
  writeFileSync(launcherShimPath(runtimeRoot, process.platform), "#!/bin/sh\n", { mode: 0o755 });
  vi.stubEnv("HOME", home);
  vi.stubEnv("USERPROFILE", home);
  vi.stubEnv("CODEX_HOME", "");
  vi.stubEnv("CLAUDE_CONFIG_DIR", "");
  vi.stubEnv("WORK_INTELLIGENCE_CONFIG_DIR", join(root, "config"));
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

describe("Agent setup with a unit left alone", () => {
  it("writes the rest, reports units rather than files, and shows the conflict on the card from then on", async () => {
    writeFileSync(codexConfig, FOREIGN_CODEX);
    const page = newPage();
    // Never set up: someone else's entry alone is not a setup conflict.
    expect(codexState(page)).not.toBe("conflict");

    const id = await agree(page);
    const preview = page.snapshot().preview!;
    expect(preview.conflicts).toEqual([]);
    expect(preview.kept.map((unit) => unit.label)).toEqual([CODEX_UNIT]);
    expect(preview.kept[0]!.reasons.length).toBeGreaterThan(0);
    const applied = await page.apply(id);

    expect(applied.ok).toBe(true);
    expect(page.snapshot().result).toEqual({ kind: "applied", changed: 4, kept: preview.kept });
    expect(readFileSync(codexConfig, "utf8")).toBe(FOREIGN_CODEX);
    expect(existsSync(join(home, ".claude.json"))).toBe(true);
    expect(codexState(page)).toBe("externally-managed");
    expect(codexCard(page)?.keptUnits).toBeUndefined();
  });

  it("shows the conflict and names the units on the card, from the files alone", async () => {
    const page = newPage();
    await page.apply(await agree(page));
    writeFileSync(join(home, ".codex", "hooks.json"), "{");
    writeFileSync(join(home, ".codex", "skills", "work-intelligence", "SKILL.md"), "mine\n");

    const names = ["Codex 相容用 skill 複本（CODEX_HOME）", CODEX_UNIT];
    expect(codexState(page)).toBe("conflict");
    expect(codexCard(newPage())?.keptUnits).toEqual(names);
    rmSync(join(home, ".codex", "hooks.json"));
    rmSync(join(home, ".codex", "skills", "work-intelligence", "SKILL.md"));
    expect(codexState(newPage())).not.toBe("conflict");
  });

  it("says that nothing needed removing rather than that it removed 0", () => {
    const removed = { kind: "removed", changed: 0, kept: [] } as const;

    expect(agentsResultMessage(removed, "zh-TW")).toBe("沒有需要移除的檔案；已清除安裝紀錄。");
    expect(agentsResultMessage(removed, "en")).toBe("No file needed removing; the install record was cleared.");
  });

  it("removes the rest and says which unit stayed", async () => {
    const page = newPage();
    await page.apply(await agree(page));
    const skill = join(home, ".claude", "skills", "work-intelligence", "SKILL.md");
    writeFileSync(skill, "edited by hand\n");

    await page.apply(await agree(page, true));

    expect(page.snapshot().result).toMatchObject({ kind: "removed", changed: 4 });
    expect(page.snapshot().result).toMatchObject({ kept: [{ label: "Claude Code skill" }] });
    expect(readFileSync(skill, "utf8")).toBe("edited by hand\n");
  });

  it("refuses the whole preview when a file changed, even one it was not going to write", async () => {
    const page = newPage();
    await page.apply(await agree(page));
    const claudeSettings = join(home, ".claude", "settings.json");
    rmSync(claudeSettings);
    const id = await agree(page);
    writeFileSync(codexConfig, FOREIGN_CODEX);

    const refused = await page.apply(id);

    expect(refused).toMatchObject({ ok: false, errorCode: "externally-modified" });
    expect(page.snapshot().result).toEqual({ kind: "changed-since-preview" });
    expect(page.snapshot().preview).toBeNull();
    expect(existsSync(claudeSettings)).toBe(false);
  });
});
