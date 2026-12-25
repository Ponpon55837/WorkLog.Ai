import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  applyAgentSetupPlan,
  createAgentSetupPlan,
  inspectAgentHooks,
  type AgentSetupPlanOptions,
} from "@work-intelligence/agent-setup";
import { createFixture, readJson, removeFixtures, writeJson, type SetupFixture } from "./fixture.js";
import { allConflicts } from "./conflicts.js";
import { HOST, hostHook, quotedShim, shim as shimOn } from "./real-entries.js";

type Json = Record<string, unknown>;

const ACTION = "claude-finalize-reminder";
const shim = (place: string): string => shimOn(place, HOST);
const reminder = (place: string): Json => hostHook(`${quotedShim(place)} ${ACTION}`);
const SETTINGS = join("~", ".claude", "settings.json");
const PRE_TOOL_USE = "^mcp__.*(work_finalize_session|work_write_idempotent)$";

function app(fixture: SetupFixture, place: string, extra: Partial<AgentSetupPlanOptions> = {}): AgentSetupPlanOptions {
  return {
    ...fixture.options,
    platform: HOST,
    agents: ["claude-code"],
    target: { kind: "launcher", shimPath: shim(place), skillSourcePath: fixture.paths.skillSource },
    ...extra,
  };
}

function apply(options: AgentSetupPlanOptions) {
  const plan = createAgentSetupPlan(options);
  applyAgentSetupPlan(plan);
  return plan;
}

const groups = (fixture: SetupFixture): Json[] =>
  (readJson(fixture.paths.claudeSettings).hooks as Record<string, Json[]>).PreToolUse!;

const preToolUse = (fixture: SetupFixture, place: string) =>
  inspectAgentHooks({ ...app(fixture, place), shimPath: shim(place) })["claude-code"].events.find(
    (event) => event.event === "PreToolUse",
  )!.state;

/** A hand-written PreToolUse reminder, taken over by the App at place "a". */
function takenOver(): SetupFixture {
  const fixture = createFixture();
  const script = resolve(fixture.options.repositoryRoot, "apps/mcp/dist/finalize-reminder.js");
  const hook = { type: "command", command: `node "${script}"` };
  writeJson(fixture.paths.claudeSettings, { hooks: { PreToolUse: [{ matcher: PRE_TOOL_USE, hooks: [hook] }] } });
  apply(app(fixture, "a", { adopt: { repositoryRoots: [fixture.options.repositoryRoot] } }));
  expect(groups(fixture)).toEqual([{ matcher: PRE_TOOL_USE, hooks: [reminder("a")] }]);
  return fixture;
}

function setMatcher(fixture: SetupFixture, matcher: string): void {
  const settings = readJson(fixture.paths.claudeSettings) as { hooks: Record<string, Json[]> };
  settings.hooks.PreToolUse![0]!.matcher = matcher;
  writeJson(fixture.paths.claudeSettings, settings);
}

afterEach(removeFixtures);

describe("a taken-over hook whose matcher the user changed", () => {
  it.each(["a", "b"])("is said, not reported as up to date, with the App at %s", (place) => {
    const fixture = takenOver();
    setMatcher(fixture, "Bash");

    const plan = apply(app(fixture, place));

    expect(allConflicts(plan)).toEqual([]);
    expect(groups(fixture)).toEqual([{ matcher: "Bash", hooks: [reminder(place)] }]);
    expect(plan.notes).toEqual([expect.stringContaining(PRE_TOOL_USE)]);
    expect(createAgentSetupPlan(app(fixture, place)).actions).toEqual(plan.notes);
    expect(preToolUse(fixture, place)).toBe("missing");
  });

  it("is not said when the changed matcher still selects the tool", () => {
    const fixture = takenOver();
    setMatcher(fixture, "mcp__work-intelligence__work_write_idempotent");

    expect(createAgentSetupPlan(app(fixture, "a")).notes).toEqual([]);
    expect(preToolUse(fixture, "a")).toBe("installed");
  });
});

describe("a taken-over Codex hook with the matcher an earlier version wrote", () => {
  it("gets the current matcher and keeps its other fields", () => {
    const fixture = createFixture();
    const options = app(fixture, "a", { agents: ["codex"] });
    apply(options);
    const hooksOf = () => (readJson(fixture.paths.codexHooks).hooks as Record<string, Json[]>).PostToolUse!;
    const current = hooksOf()[0]!.matcher as string;
    const legacy = { matcher: "^(apply_patch|.*work_finalize_session)$", hooks: hooksOf()[0]!.hooks };
    const manifest = readJson(fixture.paths.manifest);
    const entry = (manifest.components as Json[]).find((item) => item.id === "codexPostToolUseHook")!;
    Object.assign(entry, { adopted: true, expected: legacy });
    writeJson(fixture.paths.manifest, manifest);
    const [hook] = legacy.hooks as Json[];
    writeJson(fixture.paths.codexHooks, { hooks: { PostToolUse: [{ ...legacy, hooks: [{ ...hook, timeout: 7 }] }] } });

    expect(allConflicts(apply(options))).toEqual([]);

    expect(hooksOf()).toEqual([{ matcher: current, hooks: [{ ...hook, timeout: 7 }] }]);
  });
});

describe("the message for a reminder at another place", () => {
  it("names the file, the place and what to do, without a record", () => {
    const fixture = createFixture();
    writeJson(fixture.paths.claudeSettings, { hooks: { Stop: [{ hooks: [reminder("a")] }] } });

    expect(allConflicts(apply(app(fixture, "b")))).toEqual([
      `Claude Stop hook：${SETTINGS} 裡已經有一個指向另一個位置（${shim("a")}）的提醒，` +
        "保留且拒絕新增重複項目。那個位置不再使用時，刪掉該 hook 後再執行一次。",
    ]);
  });

  it("says both places are there when a taken-over hook has one at each", () => {
    const fixture = takenOver();
    writeJson(fixture.paths.claudeSettings, {
      hooks: { PreToolUse: [{ matcher: PRE_TOOL_USE, hooks: [reminder("a"), reminder("b")] }] },
    });

    expect(allConflicts(apply(app(fixture, "b")))).toEqual([
      `Claude PreToolUse hook：${SETTINGS} 裡同時有指向這次位置和另一個位置（${shim("a")}）的提醒，` +
        "兩個都保留不動。另一個位置不再使用時，刪掉指向它的 hook 後再執行一次。",
    ]);
  });
});
