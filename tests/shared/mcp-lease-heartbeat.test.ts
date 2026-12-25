import { mkdtempSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerMcpLease } from "../../packages/shared/src/mcp-runtime.js";

vi.mock("node:fs", async (original) => {
  const actual = await original<typeof import("node:fs")>();
  return { ...actual, renameSync: vi.fn(actual.renameSync) };
});

const locked = () => {
  throw Object.assign(new Error("in use"), { code: "EPERM" });
};

describe("writing an MCP lease under a file lock", () => {
  let root: string;
  let release: (() => void) | undefined;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "wi-lease-lock-"));
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  });

  afterEach(() => {
    release?.();
    vi.useRealTimers();
    rmSync(root, { recursive: true, force: true });
  });

  it("waits out a lock for the first write, and leaves later ones to the next heartbeat", () => {
    const environment = { WORK_INTELLIGENCE_HOME: root };
    vi.mocked(renameSync).mockImplementationOnce(locked);
    const lease = registerMcpLease(root, undefined, { environment, heartbeatIntervalMs: 1_000 });
    release = lease.release;
    expect(lease.registration().directoryWritable).toBe(true);

    vi.mocked(renameSync).mockClear();
    vi.mocked(renameSync).mockImplementationOnce(locked);
    vi.advanceTimersByTime(1_000);
    expect(renameSync).toHaveBeenCalledTimes(1);
    expect(lease.registration().failure).toBe("write_failed");

    vi.advanceTimersByTime(1_000);
    expect(lease.registration().directoryWritable).toBe(true);
  });
});
