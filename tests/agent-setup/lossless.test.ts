import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  applyAgentSetupPlan,
  applyAgentSetupTransaction,
  createAgentSetupPlan,
  keptUnits,
  undoAgentSetupOperation,
  type AgentSetupPlan,
} from "@work-intelligence/agent-setup";
import { createFixture, removeFixtures, type SetupFixture } from "./fixture.js";

afterEach(removeFixtures);

type Target = "codexConfig" | "claudeJson" | "claudeSettings" | "codexHooks";

const UNIT_OF: Record<Target, string> = {
  codexConfig: "codex",
  codexHooks: "codex",
  claudeJson: "claude-code",
  claudeSettings: "claude-code",
};

const LOSSY: readonly (readonly [string, Target, Buffer, string])[] = [
  ["non-UTF-8 bytes in TOML", "codexConfig", Buffer.from('# caf\xe9\nmodel = "x"\n', "latin1"), "不是 UTF-8"],
  ["non-UTF-8 bytes in JSON", "claudeJson", Buffer.from('{"note":"caf\xe9"}\n', "latin1"), "不是 UTF-8"],
  ["an integer above 2^53", "claudeJson", Buffer.from('{"id":9007199254740993}\n'), "大數字"],
  ["a number that reads as Infinity", "claudeSettings", Buffer.from('{"limit":1e400}\n'), "大數字"],
  ["a key written twice", "claudeJson", Buffer.from('{"a":"first","a":"second"}\n'), "重複的鍵"],
  ["a nested key written twice, once escaped", "codexHooks", Buffer.from('{"x":[{"a":1,"\\u0061":2}]}\n'), "重複的鍵"],
];

/** Each of these only looks like one of the above. */
const SAFE: readonly (readonly [string, string])[] = [
  ["the same key in sibling and nested objects", '{"a":{"a":1},"b":[{"a":2},{"a":3}]}'],
  ["keys, braces and big numbers inside strings", '{"a":"{\\"a\\":1,\\"a\\":9007199254740993}","b":"}"}'],
  ["a string value equal to a key", '{"a":"a","b":"a"}'],
  ["the largest safe integer and ordinary fractions", '{"a":9007199254740991,"b":-0.1,"c":1.5e3}'],
];

function write(fixture: SetupFixture, target: Target, bytes: Buffer): void {
  const path = fixture.paths[target];
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, bytes);
}

function kept(plan: AgentSetupPlan): string[] {
  return keptUnits(plan).map((unit) => unit.id);
}

describe("a file that cannot be rewritten without loss", () => {
  it.each(LOSSY)("is left byte for byte and keeps its unit: %s", (_name, target, bytes, reason) => {
    const fixture = createFixture();
    write(fixture, target, bytes);

    const plan = createAgentSetupPlan(fixture.options);

    expect(plan.conflicts).toEqual([]);
    expect(kept(plan)).toEqual([UNIT_OF[target]]);
    expect(keptUnits(plan)[0]!.conflicts.join()).toContain(reason);
    expect(applyAgentSetupPlan(plan).applied).toBe(true);
    expect(readFileSync(fixture.paths[target])).toEqual(bytes);
  });

  it.each(SAFE)("is not claimed for %s", (_name, text) => {
    const fixture = createFixture();
    write(fixture, "claudeJson", Buffer.from(text + "\n"));

    expect(kept(createAgentSetupPlan(fixture.options))).toEqual([]);
  });

  it("is not rewritten by uninstall either", () => {
    const fixture = createFixture();
    expect(applyAgentSetupPlan(createAgentSetupPlan(fixture.options)).applied).toBe(true);
    const edited = readFileSync(fixture.paths.claudeJson, "utf8").replace("{", '{\n  "id": 9007199254740993,');
    writeFileSync(fixture.paths.claudeJson, edited);

    const removal = createAgentSetupPlan(fixture.options, "uninstall");

    expect(kept(removal)).toEqual(["claude-code"]);
    expect(applyAgentSetupPlan(removal).applied).toBe(true);
    expect(readFileSync(fixture.paths.claudeJson, "utf8")).toBe(edited);
  });

  it.each([
    ["claudeJson", '{\n  "id": 9007199254740993,'],
    ["codexConfig", "# caf\xe9\n"],
  ] as const)("is left for a manual fix by undo: %s", (target, addition) => {
    const fixture = createFixture();
    const journalPath = fixture.paths.journal;
    const plan = createAgentSetupPlan(fixture.options);
    expect(applyAgentSetupTransaction(plan, { journalPath }).outcome).toBe("committed");
    const written = readFileSync(fixture.paths[target]);
    const edited =
      target === "claudeJson"
        ? Buffer.from(written.toString("utf8").replace("{", addition))
        : Buffer.concat([Buffer.from(addition, "latin1"), written]);
    writeFileSync(fixture.paths[target], edited);

    const undone = undoAgentSetupOperation(journalPath, { homeDirectory: fixture.options.homeDirectory });

    expect(undone.status).toBe("needs-manual-repair");
    expect(readFileSync(fixture.paths[target])).toEqual(edited);
  });
});
