import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { hookResponseForUnsupportedNode as gate } from "../../plugins/work-intelligence/scripts/node-range.mjs";

const RANGE = (
  JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as { engines: { node: string } }
).engines.node;
const hookResponseForUnsupportedNode = (raw: string, version: string) => gate(RANGE, raw, version, "zh-TW");

const payload = (event: string, extra: Record<string, unknown> = {}): string =>
  JSON.stringify({ hook_event_name: event, ...extra });

describe("the hook Node.js gate", () => {
  it("lets a supported Node.js through to the normal hook", () => {
    expect(hookResponseForUnsupportedNode(payload("Stop"), "24.24.0")).toEqual({ supported: true });
    expect(hookResponseForUnsupportedNode(payload("Stop"), "26.15.1")).toEqual({ supported: true });
  });

  it.each(["SessionStart", "UserPromptSubmit"])("tells the Agent in additionalContext at %s", (event) => {
    const gate = hookResponseForUnsupportedNode(payload(event), "24.22.3");
    expect(gate.supported).toBe(false);
    const output = JSON.parse((gate as { response: string }).response);
    expect(output.hookSpecificOutput).toMatchObject({ hookEventName: event });
    expect(output.hookSpecificOutput.additionalContext).toContain("24.22.3");
    expect(output.hookSpecificOutput.additionalContext).toContain("24.24.0");
    expect(output.systemMessage).toBe(output.hookSpecificOutput.additionalContext);
  });

  it("stays quiet at Stop, even the first one: UserPromptSubmit already told the Agent, so blocking would cost a turn each time", () => {
    for (const extra of [{}, { stop_hook_active: true }]) {
      expect(hookResponseForUnsupportedNode(payload("Stop", extra), "22.23.5")).toEqual({
        supported: false,
        response: null,
      });
    }
  });

  it("gives PreCompact plain instructions and keeps the per-tool events quiet", () => {
    const compact = hookResponseForUnsupportedNode(payload("PreCompact"), "26.14.0") as { response: string };
    expect(compact.response).toContain("26.14.0");
    for (const event of ["PostToolUse", "PreToolUse"]) {
      expect(hookResponseForUnsupportedNode(payload(event), "26.14.0")).toEqual({ supported: false, response: null });
    }
    expect(hookResponseForUnsupportedNode("not json", "26.14.0")).toEqual({ supported: false, response: null });
  });
});
