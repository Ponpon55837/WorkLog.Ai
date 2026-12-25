import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { inspectAgentRegistrations, keptUnits } from "@work-intelligence/agent-setup";
import { createFixture, removeFixtures, type SetupFixture } from "./fixture.js";
import { allConflicts, writtenUnits } from "./conflicts.js";
import { appInstall, appRemoval, apply } from "./real-entries.js";

const NESTED = `${"[".repeat(8000)}${"]".repeat(8000)}`;
const TOO_DEEP = {
  "8,000 levels of nesting": `{"x":${NESTED}}`,
  "4,000,000 escapes": `{"x":"${"\\n".repeat(4e6)}"}`,
  "8,000 levels inside hooks": `{"hooks":{"Stop":${NESTED}}}`,
};
const MESSAGE = "Claude Code 的 MCP 註冊與 hooks 的設定檔巢狀太深或內容太大，無法安全改寫，這次沒有變更。";

afterEach(removeFixtures);

function writeSettings(fixture: SetupFixture, text: string): void {
  mkdirSync(dirname(fixture.paths.claudeSettings), { recursive: true });
  writeFileSync(fixture.paths.claudeSettings, text);
}

describe("a settings file too deep or too large to rewrite", () => {
  it.each(Object.entries(TOO_DEEP))("leaves only its own unit alone with %s", (_label, text) => {
    const fixture = createFixture();
    writeSettings(fixture, text);
    const claudeJson = readFileSync(fixture.paths.claudeJson, "utf8");

    const plan = apply(appInstall(fixture, "a"));

    expect(plan.conflicts).toEqual([]);
    expect(keptUnits(plan).map((unit) => [unit.id, unit.conflicts])).toEqual([["claude-code", [MESSAGE]]]);
    expect(writtenUnits(plan)).toContain("codex");
    expect(readFileSync(fixture.paths.claudeSettings, "utf8") === text).toBe(true);
    expect(readFileSync(fixture.paths.claudeJson, "utf8")).toBe(claudeJson);
  });

  it("does the same on removal", () => {
    const fixture = createFixture();
    apply(appInstall(fixture, "a"));
    writeSettings(fixture, TOO_DEEP["8,000 levels inside hooks"]);

    const plan = apply(appRemoval(fixture), "uninstall");

    expect(plan.conflicts).toEqual([]);
    expect(keptUnits(plan).map((unit) => unit.id)).toEqual(["claude-code"]);
    expect(writtenUnits(plan)).toContain("codex");
  });

  it("is reported as unreadable by the registration check", () => {
    const fixture = createFixture();
    writeSettings(fixture, TOO_DEEP["8,000 levels inside hooks"]);

    expect(inspectAgentRegistrations(appInstall(fixture, "a")).unreadable).toEqual([fixture.paths.claudeSettings]);
  });

  it("is not said for an ordinary file", () => {
    const fixture = createFixture();

    expect(allConflicts(apply(appInstall(fixture, "a")))).toEqual([]);
  });
});
