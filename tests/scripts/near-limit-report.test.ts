import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { startVitest } from "vitest/node";
import { nearLimitReport } from "../helpers/near-limit-report.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

it("names the tests over half of the default limit, and not one with a limit of its own", async () => {
  const root = makeTemporaryDirectory("wi-near-limit-");
  const slow = "() => new Promise((done) => setTimeout(done, 600))";
  writeFileSync(
    join(root, "some.test.js"),
    `test("near", ${slow}); test("own limit", ${slow}, 5_000); test("quick", () => {});`,
  );
  const printed = vi.spyOn(console, "log").mockImplementation(() => undefined);
  const run = await startVitest("test", [], {
    root,
    config: false,
    globals: true,
    watch: false,
    testTimeout: 1_000,
    reporters: [nearLimitReport],
  });
  await run.close();
  const lines = printed.mock.calls.map(([line]) => String(line));
  printed.mockRestore();
  expect(lines).toEqual([
    expect.stringContaining("limit: 1"),
    expect.stringMatching(/^ {2}\d+ of 1000 ms {2}some\.test\.js > near$/),
  ]);
});
