import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createFixture, readJson, removeFixtures, writeJson, type SetupFixture } from "./fixture.js";
import { allConflicts } from "./conflicts.js";
import { appInstall, apply, HOST, hostHook, quotedShim, shim } from "./real-entries.js";

type Json = Record<string, unknown>;

const CLAUDE = { agents: ["claude-code"] } as const;
const CODEX = { agents: ["codex"] } as const;
const ACTION = "claude-finalize-reminder";

afterEach(removeFixtures);

const script = (fixture: SetupFixture, name: string): string =>
  resolve(fixture.options.repositoryRoot, "apps/mcp/dist", name);
const adoption = (fixture: SetupFixture) => ({ adopt: { repositoryRoots: [fixture.options.repositoryRoot] } });

function setServer(fixture: SetupFixture, value: Json): void {
  const config = readJson(fixture.paths.claudeJson);
  (config.mcpServers as Json)["work-intelligence"] = value;
  writeJson(fixture.paths.claudeJson, config);
}

describe("a server the user wrapped after the App took it over", () => {
  it.each([
    [
      "an extra argument",
      (fixture: SetupFixture) => ({ command: "node", args: [script(fixture, "launcher.js"), "--mine", "x"] }),
    ],
    [
      "a pnpm of their own",
      (fixture: SetupFixture) => ({
        command: "/my/wrapped/pnpm",
        args: ["--reporter=silent", "--dir", fixture.options.repositoryRoot, "start:mcp"],
      }),
    ],
  ])("is never recorded, so the App does not overwrite it, with %s", (_label, mine) => {
    const fixture = createFixture();
    setServer(fixture, { type: "stdio", command: "node", args: [script(fixture, "launcher.js")] });
    apply(appInstall(fixture, "a", { ...CLAUDE, ...adoption(fixture) }));
    const theirs = { type: "stdio", ...mine(fixture) };
    setServer(fixture, theirs);

    apply({ ...fixture.options, ...CLAUDE });
    const before = readFileSync(fixture.paths.claudeJson);
    const last = apply(appInstall(fixture, "a", CLAUDE));

    expect(allConflicts(last)).toHaveLength(1);
    expect(readFileSync(fixture.paths.claudeJson).equals(before)).toBe(true);
  });

  it("is never recorded in Codex", () => {
    const fixture = createFixture();
    const launcher = JSON.stringify(script(fixture, "launcher.js"));
    writeFileSync(
      fixture.paths.codexConfig,
      `[mcp_servers.work-intelligence]\ncommand = "node"\nargs = [${launcher}]\n`,
    );
    apply(appInstall(fixture, "a", { ...CODEX, ...adoption(fixture) }));
    const text = readFileSync(fixture.paths.codexConfig, "utf8")
      .replace(/^command = .*$/m, 'command = "node"')
      .replace(/^args = .*$/m, `args = [${launcher}, "--mine"]`);
    writeFileSync(fixture.paths.codexConfig, text);

    apply({ ...fixture.options, ...CODEX });
    const last = apply(appInstall(fixture, "a", CODEX));

    expect(allConflicts(last)).toHaveLength(1);
    expect(readFileSync(fixture.paths.codexConfig, "utf8")).toBe(text);
  });
});

/** A hand-written Stop reminder, taken over by the App at place "a". */
function takenOverStop(platform = HOST): SetupFixture {
  const fixture = createFixture();
  if (platform === HOST) {
    const hand = { type: "command", command: `node "${script(fixture, "finalize-reminder.js")}"` };
    writeJson(fixture.paths.claudeSettings, { hooks: { Stop: [{ hooks: [hand] }] } });
    apply(appInstall(fixture, "a", { ...CLAUDE, platform, ...adoption(fixture) }));
    return fixture;
  }
  // A simulated computer cannot hold a checkout path, so the record is marked as taken over.
  apply(appInstall(fixture, "a", { ...CLAUDE, platform }));
  const manifest = readJson(fixture.paths.manifest);
  for (const entry of manifest.components as Json[]) if (entry.kind !== "file") entry.adopted = true;
  writeJson(fixture.paths.manifest, manifest);
  return fixture;
}

function setStop(fixture: SetupFixture, hook: Json): void {
  const settings = readJson(fixture.paths.claudeSettings) as { hooks: Record<string, Json[]> };
  settings.hooks.Stop = [{ hooks: [hook] }];
  writeJson(fixture.paths.claudeSettings, settings);
}

const stop = (fixture: SetupFixture): Json =>
  (readJson(fixture.paths.claudeSettings).hooks as Record<string, { hooks: Json[] }[]>).Stop![0]!.hooks[0]!;

const HEAD = "${PPID+true}\n${PPID+exit}\n& ";
const TAIL = "; if (-not $?) { if ($LASTEXITCODE) { exit $LASTEXITCODE }; exit 1 }";
const command = (value: string, extra: Json = {}): Json => ({ type: "command", command: value, ...extra });
const winCall = `"${shim("b", "win32")}" ${ACTION}`;

describe("a taken-over hook moved by hand into a form setup does not write", () => {
  it.each([
    ["no PowerShell", "win32", command(winCall)],
    ["a shell and no call around it", "win32", command(winCall, { shell: "powershell" })],
    ["the App's string without its shell", "win32", command(`${HEAD}${winCall}${TAIL}`)],
    ["the call operator", "linux", command(`& "${shim("b")}" ${ACTION}`)],
    ["an argument apart", "linux", command(`'${shim("b")}' ${ACTION}`, { args: ["--mine"] })],
    ["the action apart", "linux", command(`'${shim("b")}'`, { args: [ACTION] })],
  ] as const)("is a conflict and stays, with %s", (_label, platform, theirs) => {
    const fixture = takenOverStop(platform);
    setStop(fixture, theirs);
    const options = appInstall(fixture, "b", { ...CLAUDE, platform });
    apply(options);
    const before = readFileSync(fixture.paths.claudeSettings);

    const last = apply(appInstall(fixture, "c", { ...CLAUDE, platform }));

    expect(allConflicts(last)).toHaveLength(1);
    expect(readFileSync(fixture.paths.claudeSettings).equals(before)).toBe(true);
    expect(last.actions).not.toContain("Agent 設定已是最新狀態。");
  });

  it.each([
    ["no quotes", `${shim("b", HOST)} ${ACTION}`],
    ["double quotes", `"${shim("b", HOST)}" ${ACTION}`],
    ["a doubled slash", `${quotedShim("/b")} ${ACTION}`],
  ])("is still followed with only %s changed", (_label, value) => {
    const fixture = takenOverStop();
    setStop(fixture, hostHook(value));

    expect(allConflicts(apply(appInstall(fixture, "b", { ...CLAUDE, platform: HOST })))).toEqual([]);
    expect(stop(fixture)).toEqual(hostHook(value));
    expect(allConflicts(apply(appInstall(fixture, "c", { ...CLAUDE, platform: HOST })))).toEqual([]);
    expect(stop(fixture)).toEqual(hostHook(`${quotedShim("c")} ${ACTION}`));
  });
});
