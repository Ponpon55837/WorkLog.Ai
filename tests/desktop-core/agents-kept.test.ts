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

function newPage(database: string | null = null): AgentsPage {
  const skill = join(root, "SKILL.md");
  writeFileSync(skill, "# skill\n");
  return createAgentsPage({
    state: { databasePath: () => database, locale: "zh-TW", owner: "none" } as never,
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

  it("shows the conflict of a skill file alone", async () => {
    const page = newPage();
    await page.apply(await agree(page));
    writeFileSync(join(home, ".claude", "skills", "work-intelligence", "SKILL.md"), "mine\n");

    const card = page.snapshot().cards.find((entry) => entry.id === "claude-code");

    expect(card).toMatchObject({ state: "conflict", keptUnits: ["Claude Code skill"] });
  });

  it("puts no unit on a card while the whole run is refused", async () => {
    const page = newPage();
    await page.apply(await agree(page));
    writeFileSync(join(home, ".claude", "skills", "work-intelligence", "SKILL.md"), "mine\n");
    const manifest = join(home, ".work-intelligence-agent-setup.json");
    const record = JSON.parse(readFileSync(manifest, "utf8")) as Record<string, unknown>;
    writeFileSync(manifest, JSON.stringify({ ...record, codexHomeDirectory: join(root, "elsewhere") }));

    await agree(page);

    expect(page.snapshot().preview!.conflicts).not.toEqual([]);
    expect(page.snapshot().cards.map((card) => card.keptUnits)).toEqual([undefined, undefined]);
  });

  it("applies a preview of one Agent, planned again with that selection", async () => {
    const page = newPage();
    await page.preview(false, ["codex"]);

    const applied = await page.apply(page.snapshot().preview!.id);

    expect(applied.ok).toBe(true);
    expect(existsSync(codexConfig)).toBe(true);
    expect(existsSync(join(home, ".claude.json"))).toBe(false);
  });

  it("judges a card by the plain setup, not by what taking the entry over would refuse", async () => {
    // On another database than the App's: taking it over is refused, leaving it as it is stops nothing.
    const checkout = join(root, "checkout");
    mkdirSync(join(checkout, "apps", "mcp", "dist"), { recursive: true });
    writeFileSync(join(checkout, "apps", "mcp", "dist", "index.js"), "//\n");
    const appDatabase = join(root, "app.sqlite");
    writeFileSync(appDatabase, "");
    writeFileSync(
      join(home, ".claude.json"),
      JSON.stringify({
        mcpServers: {
          "work-intelligence": {
            type: "stdio",
            command: "node",
            args: [join(checkout, "apps", "mcp", "dist", "index.js")],
            env: { WORK_INTELLIGENCE_DB: join(root, "other.sqlite") },
          },
        },
      }),
    );
    const page = newPage(appDatabase);
    await page.apply(await agree(page));
    expect(page.snapshot().result).toMatchObject({ kept: [{ label: "Claude Code 的 MCP 註冊與 hooks" }] });

    const card = page.snapshot().cards.find((entry) => entry.id === "claude-code");

    expect(card?.keptUnits).toBeUndefined();
    expect(card?.state).not.toBe("conflict");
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

describe("a preview that leaves something for the user to do", () => {
  it("carries the changed matcher of a taken-over hook, with nothing to write", async () => {
    const page = newPage();
    await page.apply(await agree(page));
    const manifestPath = join(home, ".work-intelligence-agent-setup.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as { components: { id: string }[] };
    Object.assign(
      manifest.components.find((entry) => entry.id === "claudePreToolUseHook")!,
      { adopted: true },
    );
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
    const settingsPath = join(home, ".claude", "settings.json");
    const settings = JSON.parse(readFileSync(settingsPath, "utf8")) as {
      hooks: { PreToolUse: { matcher: string }[] };
    };
    settings.hooks.PreToolUse[0]!.matcher = "Bash";
    writeFileSync(settingsPath, JSON.stringify(settings, null, 2) + "\n");

    await page.preview(false);
    const preview = page.snapshot().preview!;

    expect(preview.files).toEqual([]);
    expect(preview.notes).toEqual([expect.stringContaining("Claude PreToolUse hook")]);
  });
});

describe("Codex trust state left behind by a removed plugin", () => {
  it("is not reported as a second reminder next to the App's hooks", async () => {
    const page = newPage();
    await page.apply(await agree(page));
    writeFileSync(
      codexConfig,
      `${readFileSync(codexConfig, "utf8")}\n[hooks.state."work-intelligence@market:hooks/codex-hooks.json:stop:0:0"]\ntrusted_hash = "sha256:synthetic"\n`,
    );

    expect(codexCard(page)).toMatchObject({ hookState: "installed" });
    expect(codexCard(page)?.pluginHooksDuplicate).toBeUndefined();
  });
});

describe("the App with CLAUDE_CONFIG_DIR set", () => {
  it("writes, reads and shows the folder Claude Code reads, and no other", async () => {
    const custom = join(root, "claude custom");
    vi.stubEnv("CLAUDE_CONFIG_DIR", custom);
    const page = newPage();
    await page.apply(await agree(page));

    expect(existsSync(join(custom, ".claude.json"))).toBe(true);
    expect(existsSync(join(custom, "settings.json"))).toBe(true);
    expect(existsSync(join(home, ".claude.json"))).toBe(false);
    expect(existsSync(join(home, ".claude"))).toBe(false);
    const card = page.snapshot().cards.find((entry) => entry.id === "claude-code");
    expect(card).toMatchObject({ mcp: "desktop-managed", hookState: "installed", detected: true });
    expect(card?.claudeFolder?.fromEnvironment).toBe(true);

    await page.apply(await agree(page, true));
    expect(JSON.parse(readFileSync(join(custom, ".claude.json"), "utf8"))).not.toHaveProperty(
      "mcpServers.work-intelligence",
    );
  });
});
