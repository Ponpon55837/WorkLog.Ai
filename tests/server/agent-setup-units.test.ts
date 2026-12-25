import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runAgentSetupCli, type AgentSetupCliDependencies } from "../../apps/server/src/agent-setup.js";
import { createFixture, removeFixtures, type SetupFixture } from "../agent-setup/fixture.js";

afterEach(removeFixtures);

async function run(
  fixture: SetupFixture,
  args: string[] = [],
  whileAsked: () => void = () => {},
  answer = true,
): Promise<{ code: number; text: string }> {
  const output: string[] = [];
  const dependencies: AgentSetupCliDependencies = {
    ...fixture.options,
    print: (message) => output.push(message),
    confirm: async () => {
      whileAsked();
      return answer;
    },
  };
  const code = await runAgentSetupCli(args, dependencies);
  return { code, text: output.join("\n") };
}

function breakClaude(fixture: SetupFixture): void {
  mkdirSync(dirname(fixture.paths.claudeSettings), { recursive: true });
  writeFileSync(fixture.paths.claudeSettings, "{");
}

const KEPT = "- 保留未動：Claude Code 的 MCP 註冊與 hooks：";

describe("setup:agents with units left alone", () => {
  it("writes the rest, says how many of each, names the reason and ends with 2", async () => {
    const fixture = createFixture();
    breakClaude(fixture);

    const first = await run(fixture);

    expect(first.code).toBe(2);
    expect(first.text).toContain("已寫入 4 項；1 項保留未動：");
    expect(first.text).toContain(KEPT);
    expect(first.text).not.toContain("整批衝突");
    expect(existsSync(fixture.paths.codexSkill)).toBe(true);

    const again = await run(fixture);
    expect(again.code).toBe(2);
    expect(again.text).toContain("已寫入 0 項；1 項保留未動：");
    expect(again.text).toContain(KEPT);

    const removal = await run(fixture, ["--uninstall"]);
    expect(removal.code).toBe(0);
    expect(removal.text).toContain("已移除 4 項。");
  });

  it("keeps a unit whose settings file is too deep to rewrite, and ends with 2", async () => {
    const fixture = createFixture();
    mkdirSync(dirname(fixture.paths.claudeSettings), { recursive: true });
    const settings = `{"x":${"[".repeat(8000)}${"]".repeat(8000)}}`;
    writeFileSync(fixture.paths.claudeSettings, settings);

    const { code, text } = await run(fixture);

    expect(code).toBe(2);
    expect(text).toContain(KEPT);
    expect(text).toContain("巢狀太深或內容太大");
    expect(readFileSync(fixture.paths.claudeSettings, "utf8") === settings).toBe(true);
  });

  it("ends with 0 and reports no kept unit when nothing conflicts", async () => {
    const fixture = createFixture();

    const { code, text } = await run(fixture);

    expect(code).toBe(0);
    expect(text).toContain("Agent 設定完成：已寫入 5 項。");
    expect(text).not.toContain("保留未動");
  });

  it("says a conflict of the whole run apart from a unit left alone", async () => {
    const fixture = createFixture();
    breakClaude(fixture);
    writeFileSync(fixture.paths.manifest, "not a record");

    const { code, text } = await run(fixture);

    expect(code).toBe(1);
    expect(text).toContain("整批衝突，沒有任何項目會寫入");
    expect(text).not.toContain("已寫入");
    expect(existsSync(fixture.paths.codexSkill)).toBe(false);
  });

  it("ends with 2 when declined with a unit left alone and with 0 without one, since declining is no failure", async () => {
    const kept = createFixture();
    breakClaude(kept);

    const declined = await run(kept, [], () => {}, false);

    expect(declined.code).toBe(2);
    expect(existsSync(kept.paths.codexSkill)).toBe(false);
    expect((await run(createFixture(), [], () => {}, false)).code).toBe(0);
  });

  it("ends with the same codes in a terminal that cannot be asked", async () => {
    const fixture = createFixture();
    breakClaude(fixture);
    const quiet = { ...fixture.options, print: () => undefined };

    expect(await runAgentSetupCli([], quiet)).toBe(2);
    expect(await runAgentSetupCli([], { ...createFixture().options, print: () => undefined })).toBe(0);
    expect(existsSync(fixture.paths.codexSkill)).toBe(false);
  });

  it("names each unit left alone again in the result, after the preview", async () => {
    const fixture = createFixture();
    breakClaude(fixture);

    const { text } = await run(fixture);

    const afterResult = text.slice(text.indexOf("項保留未動："));
    expect(afterResult).toContain(KEPT);
  });

  it("writes nothing when a file changes while the question is open", async () => {
    const fixture = createFixture();

    const { code, text } = await run(fixture, [], () => breakClaude(fixture));

    expect(code).toBe(1);
    expect(text).toContain("設定檔在預覽後已變更，沒有寫入任何檔案");
    expect(existsSync(fixture.paths.codexSkill)).toBe(false);
    expect(readFileSync(fixture.paths.claudeSettings, "utf8")).toBe("{");
  });
});

describe("setup:agents --uninstall when the files are already gone", () => {
  it("says nothing needed removing", async () => {
    const fixture = createFixture();
    await run(fixture);
    for (const folder of [".agents", ".codex", ".claude"]) {
      rmSync(join(fixture.options.homeDirectory, folder), { recursive: true, force: true });
    }
    rmSync(fixture.paths.claudeJson);

    const { code, text } = await run(fixture, ["--uninstall"]);

    expect(code).toBe(0);
    expect(text).toContain("沒有需要移除的檔案；已清除安裝紀錄。");
    expect(text).not.toContain("已移除 0 項");
  });
});
