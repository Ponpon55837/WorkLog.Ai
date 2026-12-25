import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  LEGACY_CODEX_POST_TOOL_USE_MATCHER,
  applyAgentSetupTransaction,
  createAgentSetupPlan,
  undoAgentSetupOperation,
  type AgentSetupPlanOptions,
} from "@work-intelligence/agent-setup";
import { createFixture, removeFixtures, type SetupFixture } from "./fixture.js";

afterEach(removeFixtures);

const PLATFORM: NodeJS.Platform = process.platform === "win32" ? "win32" : "linux";
const SHIM =
  PLATFORM === "win32"
    ? "C:\\Users\\someone\\AppData\\Local\\Work Intelligence\\bin\\work-intelligence-launcher.cmd"
    : "/opt/Work Intelligence/bin/work-intelligence-launcher";

/** The App's setup of both Agents, with its install record gone: the settings are there, nothing says who wrote them. */
function setUpWithoutRecord(): { fixture: SetupFixture; options: AgentSetupPlanOptions } {
  const fixture = createFixture();
  const options: AgentSetupPlanOptions = {
    ...fixture.options,
    platform: PLATFORM,
    target: { kind: "launcher", shimPath: SHIM, skillSourcePath: fixture.paths.skillSource },
  };
  commit(fixture, options);
  rmSync(fixture.paths.manifest);
  return { fixture, options };
}

function commit(fixture: SetupFixture, options: AgentSetupPlanOptions): void {
  const plan = createAgentSetupPlan(options);
  expect(applyAgentSetupTransaction(plan, { journalPath: fixture.paths.journal }).outcome).toBe("committed");
}

const undo = (fixture: SetupFixture) =>
  undoAgentSetupOperation(fixture.paths.journal, { homeDirectory: fixture.options.homeDirectory });

function edit(path: string, from: string, to: string): string {
  const text = readFileSync(path, "utf8");
  expect(text).toContain(from);
  writeFileSync(path, text.replace(from, to));
  return readFileSync(path, "utf8");
}

describe("undo when there is no install record", () => {
  it("takes back an apply that only removed our database variable from the Codex registration", () => {
    const { fixture, options } = setUpWithoutRecord();
    const database = join(fixture.options.repositoryRoot, "data", "work-intelligence.sqlite");
    mkdirSync(dirname(database), { recursive: true });
    writeFileSync(database, "synthetic");
    const before = edit(
      fixture.paths.codexConfig,
      "[mcp_servers.work-intelligence]\n",
      `[mcp_servers.work-intelligence]\nenv = { WORK_INTELLIGENCE_DB = ${JSON.stringify(database)} }\n`,
    );
    commit(fixture, { ...options, appDatabasePath: database, adopt: { repositoryRoots: [options.repositoryRoot] } });
    expect(readFileSync(fixture.paths.codexConfig, "utf8")).not.toContain("WORK_INTELLIGENCE_DB");

    expect(undo(fixture).status).toBe("undone");
    expect(readFileSync(fixture.paths.codexConfig, "utf8")).toBe(before);
  });

  it("takes back an apply that only upgraded the old Codex PostToolUse matcher", () => {
    const { fixture, options } = setUpWithoutRecord();
    const hooks = join(fixture.options.homeDirectory, ".codex", "hooks.json");
    const current = JSON.parse(readFileSync(hooks, "utf8")) as { hooks: { PostToolUse: { matcher: string }[] } };
    const matcher = JSON.stringify(current.hooks.PostToolUse[0]!.matcher);
    const before = edit(hooks, matcher, JSON.stringify(LEGACY_CODEX_POST_TOOL_USE_MATCHER));
    commit(fixture, options);
    expect(readFileSync(hooks, "utf8")).toContain(matcher);

    expect(undo(fixture).status).toBe("undone");
    expect(readFileSync(hooks, "utf8")).toBe(before);
  });

  it("takes back a first install whose record was deleted afterwards", () => {
    const fixture = createFixture();
    writeFileSync(fixture.paths.codexConfig, 'model = "mine"\n');
    commit(fixture, fixture.options);
    rmSync(fixture.paths.manifest);

    expect(undo(fixture).status).toBe("undone");
    expect(readFileSync(fixture.paths.codexConfig, "utf8")).toBe('model = "mine"\n');
  });

  it("reports a file it cannot read instead of failing on it", () => {
    const fixture = createFixture();
    commit(fixture, fixture.options);
    rmSync(fixture.paths.manifest);
    const written = JSON.parse(readFileSync(fixture.paths.journal, "utf8")) as { items: { path: string }[] };
    for (const { path } of written.items) rmSync(path, { force: true });
    mkdirSync(fixture.paths.codexConfig);

    expect(undo(fixture).status).toBe("needs-manual-repair");
  });
});
