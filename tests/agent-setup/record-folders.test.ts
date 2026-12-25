import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { applyAgentSetupPlan, createAgentSetupPlan, keptUnits } from "@work-intelligence/agent-setup";
import { createFixture, readJson, removeFixtures, writeJson, type SetupFixture } from "./fixture.js";

afterEach(removeFixtures);

/** An install whose record says nothing about folders, and a CODEX_HOME that has since moved to a conflicting one. */
function movedCodexHome(): { fixture: SetupFixture; codexHomeDirectory: string } {
  const fixture = createFixture();
  expect(applyAgentSetupPlan(createAgentSetupPlan(fixture.options)).applied).toBe(true);
  const { codexHomeDirectory: _codex, claudeConfigDirectory: _claude, ...record } = readJson(fixture.paths.manifest);
  writeJson(fixture.paths.manifest, record);
  const moved = join(fixture.temporaryRoot, "moved-codex");
  mkdirSync(moved, { recursive: true });
  writeFileSync(join(moved, "config.toml"), '[mcp_servers.work-intelligence]\ncommand = "someone-else"\n');
  return { fixture, codexHomeDirectory: moved };
}

describe("the record's folder of an Agent with a unit left alone", () => {
  it("is not pointed at this run's folder, so the earlier install can still be found", () => {
    const { fixture, codexHomeDirectory } = movedCodexHome();
    const plan = createAgentSetupPlan({ ...fixture.options, codexHomeDirectory });
    expect(keptUnits(plan).map((unit) => unit.id)).toContain("codex");
    expect(applyAgentSetupPlan(plan).applied).toBe(true);

    const record = readJson(fixture.paths.manifest);

    expect(record).not.toHaveProperty("codexHomeDirectory");
    expect(record).toHaveProperty("claudeConfigDirectory");
    expect(applyAgentSetupPlan(createAgentSetupPlan(fixture.options, "uninstall")).applied).toBe(true);
    expect(readFileSync(fixture.paths.codexConfig, "utf8")).not.toContain("work-intelligence");
  });

  it("is left as it was by a removal too", () => {
    const { fixture, codexHomeDirectory } = movedCodexHome();
    const removal = createAgentSetupPlan({ ...fixture.options, codexHomeDirectory }, "uninstall");
    expect(keptUnits(removal).map((unit) => unit.id)).toEqual(["codex"]);
    expect(applyAgentSetupPlan(removal).applied).toBe(true);

    expect(readJson(fixture.paths.manifest)).not.toHaveProperty("codexHomeDirectory");
  });
});
