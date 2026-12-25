import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, sep } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  applyAgentSetupPlan,
  applyAgentSetupTransaction,
  createAgentSetupPlan,
  keptUnits,
  undoAgentSetupOperation,
} from "@work-intelligence/agent-setup";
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

describe("a record without folder fields", () => {
  it("means the default folders, so an install elsewhere leaves Codex and its record alone", () => {
    const { fixture, codexHomeDirectory } = movedCodexHome();
    const record = readFileSync(fixture.paths.manifest, "utf8");

    const plan = createAgentSetupPlan({ ...fixture.options, codexHomeDirectory });

    expect(
      keptUnits(plan)
        .flatMap((unit) => unit.conflicts)
        .join(),
    ).toContain(`上次設定 Codex 時寫在 ~${sep}.codex`);
    expect(plan.mutations.map((mutation) => mutation.path)).not.toContain(join(codexHomeDirectory, "config.toml"));
    applyAgentSetupPlan(plan);
    expect(readJson(fixture.paths.manifest).components).toEqual(JSON.parse(record).components);
  });

  it("removes from the default folders, not from this run's", () => {
    const { fixture, codexHomeDirectory } = movedCodexHome();

    const removal = createAgentSetupPlan({ ...fixture.options, codexHomeDirectory }, "uninstall");

    expect(keptUnits(removal)).toEqual([]);
    expect(applyAgentSetupPlan(removal).applied).toBe(true);
    expect(readFileSync(fixture.paths.codexConfig, "utf8")).not.toContain("work-intelligence");
    expect(readFileSync(join(codexHomeDirectory, "config.toml"), "utf8")).toContain("someone-else");
  });
});

describe("a removal undone only in part", () => {
  it("still names its folders, so a run for other folders writes nothing for those Agents", () => {
    const fixture = createFixture();
    const folders = {
      codexHomeDirectory: join(fixture.temporaryRoot, "cx"),
      claudeConfigDirectory: join(fixture.temporaryRoot, "cl"),
    };
    const options = { ...fixture.options, ...folders };
    expect(applyAgentSetupPlan(createAgentSetupPlan(options)).applied).toBe(true);
    const { journal: journalPath } = fixture.paths;
    applyAgentSetupTransaction(createAgentSetupPlan(options, "uninstall"), { journalPath });
    writeFileSync(join(folders.codexHomeDirectory, "config.toml"), 'model = "changed"\n');

    const { homeDirectory } = options;
    const undone = undoAgentSetupOperation(journalPath, { homeDirectory, ...folders });

    expect(undone.status).toBe("needs-manual-repair");
    expect(readJson(fixture.paths.manifest)).toMatchObject(folders);
    const elsewhere = createAgentSetupPlan(fixture.options);
    expect(elsewhere.units.filter((unit) => unit.changed)).toEqual([]);
    expect(
      keptUnits(elsewhere)
        .flatMap((unit) => unit.conflicts)
        .join(),
    ).toContain(folders.codexHomeDirectory);
  });
});
