// stale-report.mjs: a run that breaks off is not answered with the report of the run before it. Stand-ins take the place
// of the test runs, so this needs no built tree.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import console from "node:console";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { failingTests, Stop } from "../test-run.mjs";

const folder = mkdtempSync(join(tmpdir(), "stale-report-"));
const path = join(folder, "tests.json");
const A = "tests/a.test.ts";
const B = "tests/b.test.ts";
const file = (name, status, ...titles) => ({
  name: `/tree/${name}`,
  status,
  assertionResults: titles.map((fullName) => ({ fullName, status })),
});
const report = (...testResults) => `write(${JSON.stringify(JSON.stringify({ testResults }))});`;
const green = report(file(A, "passed", "one"), file(B, "passed", "two"));
const red = report(file(A, "passed", "one"), file(B, "failed", "two"));

/** A process that does what `body` says, in place of a test run. */
const answer = (body, expected = [A, B]) =>
  failingTests("the stand-in", path, expected, () => {
    const write = `const write = (text) => require("node:fs").writeFileSync(${JSON.stringify(path)}, text);`;
    return Promise.resolve(spawnSync(process.execPath, ["-e", `${write}${body}`]).status);
  });
const stops = async (what, body, expected) => {
  assert.deepEqual(await answer(green), [], "the green run before it");
  await assert.rejects(answer(body, expected), (error) => {
    assert(error instanceof Stop);
    console.log(`ok ${what}: ${error.message}`);
    return true;
  });
};

try {
  assert.deepEqual(await answer(green), []);
  assert.deepEqual(await answer(red + "process.exit(1)"), [`${B} > two`]);
  assert.deepEqual(await answer(report(file(A, "passed", "one"), file(B, "failed")) + "process.exit(1)"), [
    `${B} (does not load)`,
  ]);
  console.log("ok whole reports: green, a failing test, a file that does not load");
  await stops("broken off before the report", "process.exit(1)");
  assert(!existsSync(path), "the report of the run before is gone");
  await stops("killed before the report", "process.kill(process.pid, 'SIGKILL')");
  await stops("ended well without a report", "");
  await stops("broken off while writing", `write('{"testResults":[');process.exit(1)`);
  await stops("a red end no failure explains", `${green}process.exit(1)`);
  await stops("killed after a report with a failure", `${red}process.kill(process.pid, 'SIGKILL')`);
  await stops("a file left out", `${report(file(A, "failed", "one"))}process.exit(1)`);
  await stops("nothing to run", green, []);
} finally {
  rmSync(folder, { recursive: true, force: true });
}
