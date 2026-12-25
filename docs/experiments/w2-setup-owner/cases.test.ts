import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  applyAgentSetupTransaction,
  createAgentSetupPlan,
  inspectAgentHooks,
  undoAgentSetupOperation,
} from "@work-intelligence/agent-setup";
import {
  ACTION,
  apply,
  kept,
  makeCheckout,
  makeHome,
  read,
  remindersOf,
  removeHomes,
  shim,
  shimHook,
  text,
  write,
  type Home,
  type Json,
} from "./home.js";

afterEach(removeHomes);

const NOTIFY = { type: "command", command: "notify" };
const serverOf = (home: Home): Json => (read(home.claudeJson).mcpServers as Json)["work-intelligence"] as Json;
const groupsOf = (path: string, event = "Stop"): Json[] => (read(path).hooks as Json)[event] as Json[];

function takenOver(beside: Json[] = []): Home {
  const home = makeHome();
  write(home.claudeJson, {
    mcpServers: {
      "work-intelligence": {
        command: "node",
        args: [`${home.checkout}/apps/mcp/dist/launcher.js`],
        env: { MINE: "1" },
        timeout: 9,
      },
    },
  });
  const hook = { type: "command", command: `node ${home.checkout}/apps/mcp/dist/finalize-reminder.js`, timeout: 30 };
  write(home.claudeSettings, { theme: "dark", hooks: { Stop: [{ hooks: [...beside, hook] }] } });
  const appDatabasePath = join(home.checkout, "data/work-intelligence.sqlite");
  write(appDatabasePath, "");
  const adopt = { repositoryRoots: [home.checkout] };
  expect(kept(apply(home.app("a", { adopt, appDatabasePath })))).toEqual([]);
  return home;
}

describe("#726-1 a taken-over entry after the App moved", () => {
  it("1a changes only the server's command and args", () => {
    const home = takenOver();
    const mine = { env: { MINE: "1" }, timeout: 9 };
    expect(serverOf(home)).toMatchObject({ command: shim("a"), args: ["mcp"], ...mine });
    expect(kept(apply(home.app("b")))).toEqual([]);
    const { type: _type, ...rest } = serverOf(home);
    expect(rest).toEqual({ command: shim("b"), args: ["mcp"], ...mine });
  });

  it("1k refuses a server whose args the user changed after the takeover", () => {
    const home = takenOver();
    const config = read(home.claudeJson);
    ((config.mcpServers as Json)["work-intelligence"] as Json).args = ["mcp", "--mine"];
    write(home.claudeJson, config);
    const before = text(home.claudeJson);
    expect(kept(apply(home.app("b"))).length).toBeGreaterThan(0);
    expect(text(home.claudeJson)).toBe(before);
  });

  it("1b keeps the timeout of a hook alone in its group", () => {
    const home = takenOver();
    apply(home.app("b"));
    expect(groupsOf(home.claudeSettings)).toEqual([{ hooks: [{ ...shimHook("b", ACTION.claude), timeout: 30 }] }]);
  });

  it("1c moves a hook that shares its group, and only that hook", () => {
    const home = takenOver([NOTIFY]);
    apply(home.app("b"));
    expect(groupsOf(home.claudeSettings)).toEqual([
      { hooks: [NOTIFY, { ...shimHook("b", ACTION.claude), timeout: 30 }] },
    ]);
  });

  it("1d moves a hook whose timeout the user changed after the takeover, without a second one", () => {
    const home = takenOver();
    write(home.claudeSettings, text(home.claudeSettings).replace('"timeout": 30', '"timeout": 60'));
    apply(home.app("b"));
    expect(groupsOf(home.claudeSettings)).toEqual([{ hooks: [{ ...shimHook("b", ACTION.claude), timeout: 60 }] }]);
  });

  it("1e keeps an env the user added after the takeover", () => {
    const home = takenOver();
    const config = read(home.claudeJson);
    Object.assign(((config.mcpServers as Json)["work-intelligence"] as Json).env as Json, { LATER: "2" });
    write(home.claudeJson, config);
    expect(kept(apply(home.app("b")))).toEqual([]);
    expect(serverOf(home).env).toMatchObject({ MINE: "1", LATER: "2" });
    expect(serverOf(home).command).toBe(shim("b"));
  });

  it("1f can move twice and still be removed whole", () => {
    const home = takenOver([NOTIFY]);
    apply(home.app("b"));
    apply(home.app("c"));
    expect(serverOf(home).command).toBe(shim("c"));
    expect(kept(apply(home.cli(), "uninstall"))).toEqual([]);
    expect(groupsOf(home.claudeSettings)).toEqual([{ hooks: [NOTIFY] }]);
    expect(serverOf(home)).toBeUndefined();
  });

  it("1g follows a pointer the user already corrected by hand, then moves it again", () => {
    const home = takenOver();
    for (const path of [home.claudeSettings, home.claudeJson]) {
      write(path, text(path).replaceAll("/opt/a/", "/opt/b/"));
    }
    expect(kept(apply(home.app("b")))).toEqual([]);
    expect(kept(apply(home.app("c")))).toEqual([]);
    expect(remindersOf(home.claudeSettings, "Stop")).toEqual([shimHook("c", ACTION.claude).command]);
  });

  it("1h drops a shell field setup wrote when the new command has none", () => {
    const home = takenOver();
    const powershell = { shell: "powershell" };
    const hook = (groupsOf(home.claudeSettings)[0]!.hooks as Json[])[0]!;
    write(home.claudeSettings, { hooks: { Stop: [{ hooks: [{ ...hook, ...powershell }] }] } });
    const manifest = read(home.manifest);
    const entry = (manifest.components as Json[]).find((item) => item.id === "claudeStopHook")!;
    entry.expected = { hooks: [{ ...hook, ...powershell }] };
    write(home.manifest, manifest);
    apply(home.app("b"));
    expect(groupsOf(home.claudeSettings)).toEqual([{ hooks: [{ ...shimHook("b", ACTION.claude), timeout: 30 }] }]);
  });

  it("1j leaves another form of the current command alone", () => {
    const home = takenOver();
    const manifest = read(home.manifest);
    const entry = (manifest.components as Json[]).find((item) => item.id === "claudeStopHook")!;
    const hook = { type: "command", command: `& "${shim("b")}" ${ACTION.claude}`, shell: "powershell" };
    entry.expected = { hooks: [hook] };
    write(home.manifest, manifest);
    write(home.claudeSettings, { hooks: { Stop: [{ hooks: [hook] }] } });
    apply(home.app("b"));
    expect(groupsOf(home.claudeSettings)).toEqual([{ hooks: [hook] }]);
  });

  it("1i undoes the move byte for byte", () => {
    const home = takenOver([NOTIFY]);
    const before = [home.claudeJson, home.claudeSettings, home.manifest].map(text);
    const journalPath = join(home.home, ".journal.json");
    const plan = createAgentSetupPlan(home.app("b"));
    expect(applyAgentSetupTransaction(plan, { journalPath }).outcome).toBe("committed");
    expect(undoAgentSetupOperation(journalPath, { homeDirectory: home.home }).status).toBe("undone");
    expect([home.claudeJson, home.claudeSettings, home.manifest].map(text)).toEqual(before);
  });
});

describe("#726-2 a hook at another place without a record", () => {
  it.each([
    ["claude", "absent"],
    ["claude", "current"],
    ["claude", "old"],
    ["codex", "absent"],
    ["codex", "current"],
    ["codex", "old"],
  ] as const)("2a leaves one %s reminder when the MCP registration is %s", (agent, registration) => {
    const home = makeHome();
    const path = agent === "claude" ? home.claudeSettings : home.codexHooks;
    write(path, { hooks: { Stop: [{ hooks: [shimHook("a", ACTION[agent])] }] } });
    const command = shim(registration === "old" ? "a" : "b");
    if (registration !== "absent" && agent === "claude") {
      write(home.claudeJson, { mcpServers: { "work-intelligence": { type: "stdio", command, args: ["mcp"] } } });
    } else if (registration !== "absent") {
      write(home.codexConfig, `[mcp_servers.work-intelligence]\ncommand = "${command}"\nargs = ["mcp"]\n`);
    }
    const bytes = readFileSync(path);
    const plan = apply(home.app("b"));
    expect(kept(plan).length).toBeGreaterThan(0);
    expect(readFileSync(path).equals(bytes)).toBe(true);
  });

  it("2b does the same for the command line in a checkout that moved", () => {
    const home = makeHome();
    const moved = join(home.root, "moved");
    makeCheckout(moved);
    apply(home.cli());
    rmSync(home.manifest);
    write(home.claudeJson, {});
    write(home.codexConfig, "");
    apply(home.cli(moved));
    expect(remindersOf(home.claudeSettings, "Stop")).toHaveLength(1);
    expect(remindersOf(home.codexHooks, "Stop")).toHaveLength(1);
  });

  it("2d sees a hand-written PowerShell call of a launcher at another place", () => {
    const home = makeHome();
    write(home.claudeSettings, {
      hooks: {
        Stop: [
          { hooks: [{ type: "command", command: `& "${shim("a")}" ${ACTION.claude}`, shell: "powershell" }] },
        ],
      },
    });
    const before = text(home.claudeSettings);
    expect(kept(apply(home.app("b"))).length).toBeGreaterThan(0);
    expect(text(home.claudeSettings)).toBe(before);
  });

  it("2c still adds the reminder beside a hook that is not one", () => {
    const home = makeHome();
    write(home.claudeSettings, { hooks: { Stop: [{ hooks: [NOTIFY] }] } });
    expect(kept(apply(home.app("b")))).toEqual([]);
    expect(remindersOf(home.claudeSettings, "Stop")).toHaveLength(1);
  });
});

describe("#726-3 a removal undone only in part", () => {
  it("3a still names its folders, so other folders are refused", () => {
    const home = makeHome();
    const folders = { codexHomeDirectory: join(home.root, "cx"), claudeConfigDirectory: join(home.root, "cl") };
    apply(home.cli(home.checkout, folders));
    const journalPath = join(home.home, ".journal.json");
    applyAgentSetupTransaction(createAgentSetupPlan(home.cli(home.checkout, folders), "uninstall"), { journalPath });
    write(join(folders.codexHomeDirectory, "config.toml"), 'model = "changed"\n');
    const undone = undoAgentSetupOperation(journalPath, { homeDirectory: home.home, ...folders });
    expect(undone.status).toBe("needs-manual-repair");
    expect(read(home.manifest)).toMatchObject(folders);
    expect(createAgentSetupPlan(home.cli()).conflicts).toHaveLength(1);
  });
});

describe("#726-5 what setup never took over", () => {
  it("5a leaves a hand-written entry at the current place as it is", () => {
    const home = makeHome();
    const hook = { ...shimHook("b", ACTION.claude), timeout: 3 };
    write(home.claudeJson, { mcpServers: { "work-intelligence": { command: shim("b"), args: ["mcp"], env: { A: "1" } } } });
    write(home.claudeSettings, { hooks: { Stop: [{ hooks: [hook] }] } });
    const before = serverOf(home);
    expect(kept(apply(home.app("b")))).toEqual([]);
    expect(serverOf(home)).toEqual(before);
    expect(groupsOf(home.claudeSettings)).toEqual([{ hooks: [hook] }]);
  });

  it("5b still refuses a hand-written registration at another place", () => {
    const home = makeHome();
    write(home.claudeJson, { mcpServers: { "work-intelligence": { command: shim("a"), args: ["mcp"], env: { A: "1" } } } });
    const before = text(home.claudeJson);
    expect(kept(apply(home.app("b"))).length).toBeGreaterThan(0);
    expect(text(home.claudeJson)).toBe(before);
  });

  it("5c still refuses a hook setup wrote whole and the user changed", () => {
    const home = makeHome();
    apply(home.app("a"));
    const settings = read(home.claudeSettings);
    ((((settings.hooks as Json).Stop as Json[])[0]!.hooks as Json[])[0] as Json).timeout = 60;
    write(home.claudeSettings, settings);
    const before = text(home.claudeSettings);
    expect(kept(apply(home.app("b"))).length).toBeGreaterThan(0);
    expect(text(home.claudeSettings)).toBe(before);
  });
});

describe("the state shown beside it", () => {
  it("6a a leftover reminder at another place is hidden behind the current one", () => {
    const home = makeHome();
    apply(home.app("b"));
    const settings = read(home.claudeSettings);
    ((settings.hooks as Json).Stop as Json[]).push({ hooks: [shimHook("a", ACTION.claude)] });
    write(home.claudeSettings, settings);
    const plan = createAgentSetupPlan(home.app("b"));
    // Not part of #726: today's state, kept here so a later change to it is seen.
    expect(inspectAgentHooks({ ...home.app("b"), shimPath: shim("b") })["claude-code"].state).toBe("installed");
    expect(plan.findings).toEqual([]);
    expect(kept(plan)).toEqual([]);
  });
});
