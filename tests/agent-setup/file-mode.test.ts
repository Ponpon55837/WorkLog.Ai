import { chmodSync, statSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import {
  applyAgentSetupPlan,
  applyAgentSetupTransaction,
  createAgentSetupPlan,
  undoAgentSetupOperation,
} from "@work-intelligence/agent-setup";
import { createFixture, removeFixtures } from "./fixture.js";

afterEach(removeFixtures);

const modeOf = (path: string): number => statSync(path).mode & 0o777;

// Windows has no permission bits beyond read-only, and a read-only file cannot be replaced there.
describe.skipIf(process.platform === "win32")("a rewritten file keeps the permissions it has now", () => {
  it.each([0o600, 0o664])("when they became %s after the preview, through apply and undo", (mode) => {
    const fixture = createFixture();
    const { claudeJson, journal } = fixture.paths;
    chmodSync(claudeJson, 0o644);
    const plan = createAgentSetupPlan(fixture.options);
    chmodSync(claudeJson, mode);

    expect(applyAgentSetupTransaction(plan, { journalPath: journal }).outcome).toBe("committed");
    expect(modeOf(claudeJson)).toBe(mode);

    chmodSync(claudeJson, 0o640);
    expect(undoAgentSetupOperation(journal, { homeDirectory: fixture.options.homeDirectory }).status).toBe("undone");
    expect(modeOf(claudeJson)).toBe(0o640);
  });

  it("on the command line too", () => {
    const fixture = createFixture();
    const plan = createAgentSetupPlan(fixture.options);
    chmodSync(fixture.paths.claudeJson, 0o600);

    expect(applyAgentSetupPlan(plan).applied).toBe(true);

    expect(modeOf(fixture.paths.claudeJson)).toBe(0o600);
  });
});
