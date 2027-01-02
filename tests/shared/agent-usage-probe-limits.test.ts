import { rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import {
  summarizeFiles,
  UsageScanAbortedError,
  UsageScanTimeoutError,
} from "../../packages/shared/src/agent-usage/index.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const PARENT = "aaaaaaaa-0000-4000-8000-000000000001";
const CHILD = "bbbbbbbb-0000-4000-8000-000000000002";
const SINCE = "2026-02-02T00:00:00Z";

/** Runs when the scanner opens the older parent, so the limit is crossed after the main pass. */
const hook = vi.hoisted(() => ({ onParent: (): void => {} }));

vi.mock("../../packages/shared/src/agent-usage/extract.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../packages/shared/src/agent-usage/extract.js")>();
  return {
    ...original,
    extractFile: (...args: Parameters<typeof original.extractFile>) => {
      if (args[0].includes(`-${PARENT}.`)) hook.onParent();
      return original.extractFile(...args);
    },
  };
});

const root = makeTemporaryDirectory("wi-usage-probe-");
const line = (timestamp: string, type: string, payload: object) => `${JSON.stringify({ timestamp, type, payload })}\n`;
const count = (timestamp: string) =>
  line(timestamp, "event_msg", {
    type: "token_count",
    info: { total_token_usage: { input_tokens: 100 }, last_token_usage: { input_tokens: 100 } },
  });
const parent = join(root, `rollout-2026-02-01T12-00-00-${PARENT}.jsonl`);
writeFileSync(parent, line("2026-02-01T12:00:00Z", "session_meta", { id: PARENT }) + count("2026-02-01T12:00:01Z"));
utimesSync(parent, new Date("2026-02-01T12:00:00Z"), new Date("2026-02-01T12:00:00Z"));
writeFileSync(
  join(root, `rollout-2026-02-02T12-00-00-${CHILD}.jsonl`),
  line("2026-02-02T12:00:00Z", "session_meta", { id: CHILD, forked_from_id: PARENT }) + count("2026-02-02T12:00:01Z"),
);

afterEach(() => {
  hook.onParent = () => {};
  vi.restoreAllMocks();
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("reading an older parent conversation", () => {
  it("stops when the scan is cancelled", async () => {
    const controller = new AbortController();
    hook.onParent = () => controller.abort();
    await expect(summarizeFiles([root], { since: SINCE, signal: controller.signal })).rejects.toBeInstanceOf(
      UsageScanAbortedError,
    );
  });

  it("stops at the scan deadline", async () => {
    const deadlineMs = Date.now() + 60_000;
    hook.onParent = () => vi.spyOn(Date, "now").mockReturnValue(deadlineMs + 1);
    await expect(summarizeFiles([root], { since: SINCE, deadlineMs })).rejects.toBeInstanceOf(UsageScanTimeoutError);
  });
});
