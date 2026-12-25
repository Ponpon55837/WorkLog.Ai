import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  defaultAgentSetupDependencies,
  runAgentSetupCli,
  type AgentSetupCliDependencies,
} from "../../apps/server/src/agent-setup.js";
import { processLanguage, writeDisplayLanguage } from "../../plugins/work-intelligence/scripts/display-language.mjs";
import { createFixture, removeFixtures } from "../agent-setup/fixture.js";

const HAN = /\p{Script=Han}/u;

afterEach(() => {
  removeFixtures();
  writeDisplayLanguage("zh-TW");
});

async function run(dependencies: AgentSetupCliDependencies, args: string[], answer = true): Promise<string> {
  const output: string[] = [];
  await runAgentSetupCli(args, {
    ...dependencies,
    print: (message) => output.push(message),
    confirm: async (question) => {
      output.push(question);
      return answer;
    },
  });
  return output.join("\n");
}

describe("setup:agents output language", () => {
  it("takes the language the process already decided", () => {
    writeDisplayLanguage("en-US");
    expect(processLanguage()).toBe("en-US");
    expect(defaultAgentSetupDependencies(() => {}).language).toBe("en-US");
  });

  it("keeps the zh-TW sentences the goldens do not reach", async () => {
    const fixture = createFixture();
    const dependencies: AgentSetupCliDependencies = { ...fixture.options, language: "zh-TW", print: () => {} };
    expect(await run(dependencies, [], false)).toContain("已取消；設定未變更。");
    expect(await run(dependencies, [])).toContain("Agent 設定完成：已寫入 ");
    expect(await run(dependencies, ["--uninstall"])).toContain("Work Intelligence 設定已解除安裝：已移除 ");
    expect(await run(dependencies, ["--nope"])).toBe("不支援的參數：--nope");
  });

  it("writes preview, cancel, apply, uninstall, conflict and argument errors without Chinese in en-US", async () => {
    const fixture = createFixture();
    const dependencies: AgentSetupCliDependencies = { ...fixture.options, language: "en-US", print: () => {} };
    const outputs = [
      await run(dependencies, [], false),
      await run(dependencies, []),
      await run(dependencies, ["--uninstall"]),
      await run(dependencies, ["--nope"]),
    ];
    mkdirSync(dirname(fixture.paths.claudeSettings), { recursive: true });
    writeFileSync(fixture.paths.claudeSettings, "{");
    outputs.push(await run(dependencies, []));

    expect(outputs[0]).toContain("Cancelled; no settings were changed.");
    expect(outputs[1]).toContain("Agent setup is complete: ");
    expect(outputs[2]).toContain("The Work Intelligence settings were uninstalled: ");
    expect(outputs[3]).toBe("Unsupported argument: --nope");
    expect(outputs[4]).toContain("- Left untouched: Claude Code MCP registration and hooks: ");
    expect(outputs.flatMap((text) => text.split("\n")).filter((line) => HAN.test(line))).toEqual([]);
    expect(readFileSync(fixture.paths.claudeSettings, "utf8")).toBe("{");
  });
});
