// The two outstanding-item digests of the context keep a pending completeness (#659): the answer must not read as whole.
import { rmSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

describe("context outstanding digests and a pending completeness", () => {
  it.each(["contextOutstandingItemDigest", "contextContinuedDigest"])("%s keeps it", (method) => {
    const root = makeTemporaryDirectory("context-pending-");
    const store = new WorkIntelligenceStore(":memory:");
    cleanups.push(() => {
      store.close();
      rmSync(root, { recursive: true, force: true });
    });
    const completeness = { state: "pending", projection: "session_paths", reason: "behind" };
    const service = (store as unknown as { contextRecallService: Record<string, (input: unknown) => unknown> })
      .contextRecallService;
    const digest = service[method]!.call(service, { items: [], total: 0, omitted: 0, completeness });
    expect(digest).toMatchObject({ completeness });
  });
});
