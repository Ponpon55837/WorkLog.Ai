import { describe, expect, it } from "vitest";
import { nextCursorOf } from "../../../apps/web/src/composables/useCursorPages.js";

describe("nextCursorOf", () => {
  it("keeps the cursor of a pending page, and has none without one", () => {
    const pending = { state: "pending", projection: "session_paths", reason: "behind" } as const;
    expect(nextCursorOf({ ...pending, nextCursor: "c" })).toBe("c");
    expect(nextCursorOf(pending)).toBeUndefined();
    expect(nextCursorOf({ state: "complete" })).toBeUndefined();
  });
});
