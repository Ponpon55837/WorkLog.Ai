import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  CLAUDE_PRE_TOOL_USE_MATCHER,
  CODEX_POST_TOOL_USE_MATCHER,
  CODEX_PRE_TOOL_USE_MATCHER,
  inspectAgentHooks,
  LEGACY_CODEX_POST_TOOL_USE_MATCHER,
} from "@work-intelligence/agent-setup";
import { createFixture, readJson, removeFixtures, writeJson, type SetupFixture } from "./fixture.js";
import { allConflicts } from "./conflicts.js";
import { appInstall, apply, shim } from "./real-entries.js";

type Json = Record<string, unknown>;

afterEach(removeFixtures);

const AGENTS = {
  codex: { action: "codex-finalize-reminder", path: (fixture: SetupFixture) => fixture.paths.codexHooks },
  "claude-code": { action: "claude-finalize-reminder", path: (fixture: SetupFixture) => fixture.paths.claudeSettings },
} as const;
type Agent = keyof typeof AGENTS;

const EVENTS: Record<Agent, readonly string[]> = {
  "claude-code": ["Stop", "PreCompact", "PreToolUse", "SessionStart"],
  codex: ["PostToolUse", "Stop", "UserPromptSubmit", "PreToolUse", "SessionStart"],
};

/** Our reminder at place "b", in one group with this matcher. */
function written(agent: Agent, event: string, matcher: string | undefined): SetupFixture {
  const fixture = createFixture();
  const hook = { type: "command", command: `'${shim("b")}' ${AGENTS[agent].action}` };
  const group = { ...(matcher === undefined ? {} : { matcher }), hooks: [hook] };
  writeJson(AGENTS[agent].path(fixture), { hooks: { [event]: [group] } });
  return fixture;
}

const groupsOf = (fixture: SetupFixture, agent: Agent, event: string): Json[] =>
  (readJson(AGENTS[agent].path(fixture)).hooks as Record<string, Json[]>)[event]!;

const stateOf = (fixture: SetupFixture, agent: Agent, event: string): string =>
  inspectAgentHooks({ ...appInstall(fixture, "b"), shimPath: shim("b") })[agent].events.find(
    (item) => item.event === event,
  )!.state;

const app = (fixture: SetupFixture, agent: Agent) => appInstall(fixture, "b", { agents: [agent] });

describe("a reminder under a matcher of the user", () => {
  it.each([".*", "*", "", undefined])("is kept when the matcher %j selects every tool", (matcher) => {
    const fixture = written("codex", "PostToolUse", matcher);

    expect(allConflicts(apply(app(fixture, "codex")))).toEqual([]);
    expect(groupsOf(fixture, "codex", "PostToolUse")).toHaveLength(1);
    expect(stateOf(fixture, "codex", "PostToolUse")).toBe("installed");
  });

  it("is a conflict, with no second one, when the matcher misses a tool", () => {
    const fixture = written("codex", "PostToolUse", "apply_patch|Edit");

    expect(allConflicts(apply(app(fixture, "codex")))).toHaveLength(1);
    expect(groupsOf(fixture, "codex", "PostToolUse")).toHaveLength(1);
  });

  it("reads a list of exact names as Claude Code does", () => {
    const fixture = written("claude-code", "PreToolUse", "Bash, mcp__work-intelligence__work_write_idempotent");

    expect(allConflicts(apply(app(fixture, "claude-code")))).toEqual([]);
    expect(groupsOf(fixture, "claude-code", "PreToolUse")).toHaveLength(1);
    expect(stateOf(fixture, "claude-code", "PreToolUse")).toBe("installed");
  });

  it("takes a comma in a Codex matcher for a pattern, not for a list", () => {
    const fixture = written("codex", "PreToolUse", "Bash, mcp__work_intelligence__work_write_idempotent");

    expect(allConflicts(apply(app(fixture, "codex")))).toHaveLength(1);
    expect(groupsOf(fixture, "codex", "PreToolUse")).toHaveLength(1);
  });

  it("is not called changed in a taken-over hook that still fires", () => {
    const fixture = createFixture();
    const script = resolve(fixture.options.repositoryRoot, "apps/mcp/dist/codex-finalize-reminder.js");
    const hand = { type: "command", command: `node "${script}"` };
    writeJson(fixture.paths.codexHooks, { hooks: { PostToolUse: [{ matcher: ".*", hooks: [hand] }] } });
    const adopt = { repositoryRoots: [fixture.options.repositoryRoot] };
    apply({ ...app(fixture, "codex"), adopt });

    const plan = apply(app(fixture, "codex"));

    expect(plan.notes).toEqual([]);
    expect(groupsOf(fixture, "codex", "PostToolUse").map((group) => group.matcher)).toEqual([".*"]);
    expect(stateOf(fixture, "codex", "PostToolUse")).toBe("installed");
  });

  const MATCHERS = [
    undefined,
    "",
    "*",
    ".*",
    "Bash",
    "compact",
    "startup|compact",
    "apply_patch",
    "apply_patch|Edit",
    "apply_patch|mcp__work_intelligence__work_write_idempotent",
    "mcp__work-intelligence__work_write_idempotent",
    "mcp__work_intelligence__work_write_idempotent",
    CLAUDE_PRE_TOOL_USE_MATCHER,
    CODEX_POST_TOOL_USE_MATCHER,
    CODEX_PRE_TOOL_USE_MATCHER,
    LEGACY_CODEX_POST_TOOL_USE_MATCHER,
  ];

  it.each((Object.keys(EVENTS) as Agent[]).flatMap((agent) => EVENTS[agent].map((event) => [agent, event] as const)))(
    "never leaves %s %s as it is while the status check calls it missing",
    (agent, event) => {
      let kept = 0;
      for (const matcher of MATCHERS) {
        const fixture = written(agent, event, matcher);
        const before = readFileSync(AGENTS[agent].path(fixture), "utf8");
        const plan = apply(app(fixture, agent));
        if (allConflicts(plan).length) {
          expect(readFileSync(AGENTS[agent].path(fixture), "utf8")).toBe(before);
          continue;
        }
        if (groupsOf(fixture, agent, event).length > 1) continue;
        kept += 1;
        expect(stateOf(fixture, agent, event), `matcher ${matcher}`).not.toBe("missing");
      }
      expect(kept).toBeGreaterThan(0);
    },
  );
});
