// The four lines index-main writes to stderr, in the process language (#724). Each failure is injected.
import { rmSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { writeDisplayLanguage } from "../../plugins/work-intelligence/scripts/display-language.mjs";
import { PROCESS_TEXT } from "../../apps/mcp/src/process-text.js";

const lease = vi.hoisted(() => ({ fail: true }));

vi.mock("@work-intelligence/shared/mcp-runtime", async (original) => ({
  ...(await original<object>()),
  mcpKeepsLease: () => true,
  registerMcpLease: () => {
    if (lease.fail) throw new Error("synthetic");
    return { registration: () => ({ directoryWritable: false, failure: "permission_denied", errorCode: "EACCES" }) };
  },
}));
vi.mock("../../apps/mcp/src/agent-observation.js", () => ({
  AgentObservationRecorder: class {
    constructor(private readonly options: { onError: () => void }) {}
    attach() {
      this.options.onError();
    }
  },
}));
vi.mock("@modelcontextprotocol/sdk/server/stdio.js", () => ({
  StdioServerTransport: class {
    start() {
      return Promise.reject(new Error("synthetic"));
    }
  },
}));

describe("what the MCP process writes to stderr", () => {
  it("is in the process language", async () => {
    writeDisplayLanguage("en-US");
    const lines: string[] = [];
    const error = vi.spyOn(console, "error").mockImplementation((line) => void lines.push(String(line)));
    const exitCode = process.exitCode;
    const { main } = await import("../../apps/mcp/src/index-main.js");
    const build = { distHash: "none", compatibilityId: "none" };
    await main(build);
    lease.fail = false;
    await main(build);
    process.exitCode = exitCode;
    error.mockRestore();
    writeDisplayLanguage("zh-TW");
    rmSync(process.env.WORK_INTELLIGENCE_DB!, { force: true });

    expect(lines).toContain(PROCESS_TEXT.runtimeStateUnwritable["en-US"]());
    expect(lines).toContain(
      PROCESS_TEXT.leaseUnwritable["en-US"]({ failure: "permission_denied", errorCode: "EACCES" }),
    );
    expect(lines).toContain(PROCESS_TEXT.observationUnwritable["en-US"]());
    expect(lines).toContain(PROCESS_TEXT.transportFailed["en-US"]());
    expect(lines.join("\n")).not.toMatch(/\p{Script=Han}/u);
  });
});
