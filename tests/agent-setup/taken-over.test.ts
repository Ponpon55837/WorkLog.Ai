import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  applyAgentSetupPlan,
  applyAgentSetupTransaction,
  createAgentSetupPlan,
  undoAgentSetupOperation,
  type AgentSetupPlanOptions,
} from "@work-intelligence/agent-setup";
import { createFixture, readJson, removeFixtures, writeJson, type SetupFixture } from "./fixture.js";
import { allConflicts } from "./conflicts.js";

type Json = Record<string, unknown>;

const NOTIFY = { type: "command", command: "notify" };
const ACTION = "claude-finalize-reminder";
const shim = (place: string): string => `/opt/${place}/bin/work-intelligence-launcher`;
const reminder = (place: string): Json => ({ type: "command", command: `'${shim(place)}' ${ACTION}` });
const script = (fixture: SetupFixture, name: string): string =>
  join(fixture.options.repositoryRoot, "apps", "mcp", "dist", name).replaceAll("\\", "/");

function database(fixture: SetupFixture): string {
  return join(fixture.options.repositoryRoot, "data", "work-intelligence.sqlite");
}

function app(fixture: SetupFixture, place: string, extra: Partial<AgentSetupPlanOptions> = {}): AgentSetupPlanOptions {
  return {
    ...fixture.options,
    platform: "linux",
    agents: ["claude-code"],
    target: { kind: "launcher", shimPath: shim(place), skillSourcePath: fixture.paths.skillSource },
    appDatabasePath: database(fixture),
    ...extra,
  };
}

function apply(options: AgentSetupPlanOptions, mode: "install" | "uninstall" = "install") {
  const plan = createAgentSetupPlan(options, mode);
  applyAgentSetupPlan(plan);
  return plan;
}

const server = (fixture: SetupFixture): Json =>
  (readJson(fixture.paths.claudeJson).mcpServers as Record<string, Json>)["work-intelligence"]!;
const stopGroups = (fixture: SetupFixture): Json[] =>
  (readJson(fixture.paths.claudeSettings).hooks as Record<string, Json[]>).Stop!;

function setServer(fixture: SetupFixture, value: Json): void {
  const config = readJson(fixture.paths.claudeJson);
  (config.mcpServers as Json)["work-intelligence"] = value;
  writeJson(fixture.paths.claudeJson, config);
}

/** A hand-written checkout setup, taken over by the App at place "a". */
function takenOver(beside: Json[] = [], env: Record<string, string> = { MINE: "1" }, matcher?: string): SetupFixture {
  const fixture = createFixture();
  mkdirSync(dirname(database(fixture)), { recursive: true });
  writeFileSync(database(fixture), "");
  const command = `node "${script(fixture, "finalize-reminder.js")}"`;
  setServer(fixture, { command: "node", args: [script(fixture, "launcher.js")], env, timeout: 9 });
  const hook = { type: "command", command, timeout: 30 };
  writeJson(fixture.paths.claudeSettings, {
    theme: "dark",
    hooks: { Stop: [{ ...(matcher ? { matcher } : {}), hooks: [...beside, hook] }] },
  });
  const adopt = { repositoryRoots: [fixture.options.repositoryRoot] };
  expect(allConflicts(apply(app(fixture, "a", { adopt })))).toEqual([]);
  return fixture;
}

/** An adoption as Apps 1.6.54-1.6.60 left it: the checkout database written into the server and its record. */
function oldAdoption(value: (fixture: SetupFixture) => string): SetupFixture {
  const fixture = takenOver([], {});
  const env = { WORK_INTELLIGENCE_DB: value(fixture) };
  setServer(fixture, { ...server(fixture), env });
  const manifest = readJson(fixture.paths.manifest);
  const entry = (manifest.components as Json[]).find((item) => item.id === "claudeMcp")!;
  entry.expected = { ...(entry.expected as Json), env };
  writeJson(fixture.paths.manifest, manifest);
  return fixture;
}

afterEach(removeFixtures);

describe("an entry setup took over, after the App moved", () => {
  it("changes only the server's command and args", () => {
    const fixture = takenOver();
    expect(allConflicts(apply(app(fixture, "b")))).toEqual([]);
    expect(server(fixture)).toEqual({ command: shim("b"), args: ["mcp"], env: { MINE: "1" }, timeout: 9 });
  });

  it("keeps an env the user added later", () => {
    const fixture = takenOver();
    setServer(fixture, { ...server(fixture), env: { MINE: "1", LATER: "2" } });
    apply(app(fixture, "b"));
    expect(server(fixture)).toMatchObject({ command: shim("b"), env: { MINE: "1", LATER: "2" } });
  });

  it("refuses a server whose args the user changed", () => {
    const fixture = takenOver();
    setServer(fixture, { ...server(fixture), args: ["mcp", "--mine"] });
    const before = readFileSync(fixture.paths.claudeJson);
    expect(allConflicts(apply(app(fixture, "b")))).not.toEqual([]);
    expect(readFileSync(fixture.paths.claudeJson).equals(before)).toBe(true);
  });

  it.each([
    ["alone in its group", [], 30],
    ["sharing its group", [NOTIFY], 30],
    ["with a timeout changed since", [], 60],
  ])("moves only that hook %s", (_label, beside, timeout) => {
    const fixture = takenOver(beside);
    writeFileSync(
      fixture.paths.claudeSettings,
      readFileSync(fixture.paths.claudeSettings, "utf8").replace('"timeout": 30', `"timeout": ${timeout}`),
    );
    apply(app(fixture, "b"));
    expect(stopGroups(fixture)).toEqual([{ hooks: [...beside, { ...reminder("b"), timeout }] }]);
  });

  it("drops a shell field the new command has no use for", () => {
    const fixture = takenOver();
    const manifest = readJson(fixture.paths.manifest);
    const entry = (manifest.components as Json[]).find((item) => item.id === "claudeStopHook")!;
    const hook = { ...reminder("a"), shell: "powershell", timeout: 30 };
    entry.expected = { hooks: [hook] };
    writeJson(fixture.paths.manifest, manifest);
    writeJson(fixture.paths.claudeSettings, { hooks: { Stop: [{ hooks: [hook] }] } });
    apply(app(fixture, "b"));
    expect(stopGroups(fixture)).toEqual([{ hooks: [{ ...reminder("b"), timeout: 30 }] }]);
  });

  it.each([
    ["the same way", (place: string) => `'${shim(place)}' ${ACTION}`],
    ["without quotes", (place: string) => `${shim(place)} ${ACTION}`],
    ["with double quotes", (place: string) => `"${shim(place)}" ${ACTION}`],
  ])("follows a hand move written %s, and moves again", (_label, command) => {
    const fixture = takenOver();
    writeJson(fixture.paths.claudeSettings, {
      hooks: { Stop: [{ hooks: [{ type: "command", command: command("b") }] }] },
    });
    setServer(fixture, { ...server(fixture), command: `/opt//b/bin/work-intelligence-launcher` });

    expect(allConflicts(apply(app(fixture, "b")))).toEqual([]);
    expect(stopGroups(fixture)).toEqual([{ hooks: [{ type: "command", command: command("b") }] }]);
    expect(allConflicts(apply(app(fixture, "c")))).toEqual([]);

    expect(stopGroups(fixture)).toEqual([{ hooks: [reminder("c")] }]);
    expect(server(fixture)).toMatchObject({ command: shim("c"), env: { MINE: "1" } });
  });

  it("does not record a wrapped command as its own, which a later move would overwrite", () => {
    const fixture = takenOver();
    const wrapped = { type: "command", command: `'${shim("b")}' ${ACTION} || true` };
    writeJson(fixture.paths.claudeSettings, { hooks: { Stop: [{ hooks: [wrapped] }] } });

    apply(app(fixture, "b"));
    apply(app(fixture, "c"));

    expect(stopGroups(fixture)).toEqual([{ hooks: [wrapped] }]);
  });

  it.each([
    ["a copy", ["a", "a"]],
    ["one at the old place and one at the new", ["a", "b"]],
  ])("leaves %s alone", (_label, places) => {
    const fixture = takenOver();
    const hooks = places.map((place) => ({ ...reminder(place), timeout: 30 }));
    writeJson(fixture.paths.claudeSettings, { hooks: { Stop: [{ hooks }] } });
    const before = readFileSync(fixture.paths.claudeSettings);

    expect(allConflicts(apply(app(fixture, "b")))).toHaveLength(1);
    expect(readFileSync(fixture.paths.claudeSettings).equals(before)).toBe(true);
  });

  it("can move twice and still be removed whole", () => {
    const fixture = takenOver([NOTIFY]);
    apply(app(fixture, "b"));
    apply(app(fixture, "c"));
    expect(allConflicts(apply(app(fixture, "c"), "uninstall"))).toEqual([]);
    expect(stopGroups(fixture)).toEqual([{ hooks: [NOTIFY] }]);
    expect(readJson(fixture.paths.claudeJson).mcpServers).not.toHaveProperty("work-intelligence");
  });

  it("undoes the move byte for byte", () => {
    const fixture = takenOver([NOTIFY]);
    const { claudeJson, claudeSettings, manifest, journal: journalPath } = fixture.paths;
    const read = () => [claudeJson, claudeSettings, manifest].map((path) => readFileSync(path, "utf8"));
    const before = read();
    applyAgentSetupTransaction(createAgentSetupPlan(app(fixture, "b")), { journalPath });
    const { homeDirectory } = fixture.options;
    expect(undoAgentSetupOperation(journalPath, { homeDirectory }).status).toBe("undone");
    expect(read()).toEqual(before);
  });
});

describe("a database variable in a server setup took over", () => {
  it("is dropped, record included, when it names the App's database", () => {
    const fixture = oldAdoption(database);
    const plan = apply(app(fixture, "a"));

    expect(allConflicts(plan)).toEqual([]);
    expect(plan.actions.join("\n")).toContain("mcpServers.work-intelligence.env.WORK_INTELLIGENCE_DB");
    expect(server(fixture)).not.toHaveProperty("env");
    expect(allConflicts(apply(app(fixture, "a"), "uninstall"))).toEqual([]);
    expect(readJson(fixture.paths.claudeJson).mcpServers).not.toHaveProperty("work-intelligence");
  });

  it.each(["WORK_INTELLIGENCE_DB", "WORK_INTELLIGENCE_HOME"])("stops the Agent when %s points elsewhere", (name) => {
    const fixture = takenOver();
    setServer(fixture, { ...server(fixture), env: { [name]: script(fixture, "index.js") } });
    const before = readFileSync(fixture.paths.claudeSettings);

    const conflicts = allConflicts(apply(app(fixture, "b")));

    expect(conflicts.join()).toContain(`mcpServers.work-intelligence.env.${name} 讓 MCP 不使用 App 的資料庫`);
    expect(server(fixture).command).toBe(shim("a"));
    expect(readFileSync(fixture.paths.claudeSettings).equals(before)).toBe(true);
  });

  it("is left alone in a server setup never took over", () => {
    const fixture = createFixture();
    const value = { type: "stdio", command: shim("a"), args: ["mcp"], env: { WORK_INTELLIGENCE_DB: "/x.sqlite" } };
    setServer(fixture, value);
    expect(allConflicts(apply(app(fixture, "a")))).toEqual([]);
    expect(server(fixture)).toEqual(value);
  });
});

describe("a Codex server setup took over and the user spelled differently", () => {
  it("is kept, recorded as written, and moved the next time", () => {
    const fixture = createFixture();
    const options = (place: string, extra: Partial<AgentSetupPlanOptions> = {}): AgentSetupPlanOptions => {
      const base = app(fixture, place, { agents: ["codex"], ...extra });
      delete base.appDatabasePath;
      return base;
    };
    const config = (command: string): string =>
      `[mcp_servers.work-intelligence]\ncommand = "${command}"\nargs = ["mcp"]\nstartup_timeout_sec = 9\n`;
    writeFileSync(
      fixture.paths.codexConfig,
      `[mcp_servers.work-intelligence]\ncommand = "node"\nargs = ["${script(fixture, "launcher.js")}"]\nstartup_timeout_sec = 9\n`,
    );
    apply(options("a", { adopt: { repositoryRoots: [fixture.options.repositoryRoot] } }));
    writeFileSync(fixture.paths.codexConfig, config("/opt//b/bin/work-intelligence-launcher"));

    expect(allConflicts(apply(options("b")))).toEqual([]);
    expect(createAgentSetupPlan(options("b")).mutations).toEqual([]);
    expect(readFileSync(fixture.paths.codexConfig, "utf8")).toBe(config("/opt//b/bin/work-intelligence-launcher"));
    expect(allConflicts(apply(options("c")))).toEqual([]);
    expect(readFileSync(fixture.paths.codexConfig, "utf8")).toBe(config(shim("c")));
  });
});
