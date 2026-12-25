import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  applyAgentSetupPlan,
  createAgentSetupPlan,
  isPlanCurrent,
  keptUnits,
  type AgentSetupPlan,
  type AgentSetupPlanOptions,
  type AgentSetupUnitId,
} from "@work-intelligence/agent-setup";
import { createFixture, readJson, removeFixtures, writeJson, type SetupFixture } from "./fixture.js";
import { allConflicts, recordEntries, writtenUnits } from "./conflicts.js";

afterEach(removeFixtures);

const UNITS: readonly AgentSetupUnitId[] = ["codexSkill", "codexLegacySkill", "claudeSkill", "codex", "claude-code"];

function unitFiles(fixture: SetupFixture): Record<AgentSetupUnitId, string[]> {
  const { paths, options } = fixture;
  const skill = (folder: string): string => join(options.homeDirectory, folder, "work-intelligence", "SKILL.md");
  return {
    codexSkill: [paths.codexSkill],
    codexLegacySkill: [skill(join(".codex", "skills"))],
    claudeSkill: [skill(join(".claude", "skills"))],
    codex: [paths.codexConfig, paths.codexHooks],
    "claude-code": [paths.claudeJson, paths.claudeSettings],
  };
}

function read(path: string): string | undefined {
  return existsSync(path) ? readFileSync(path, "utf8") : undefined;
}

function contents(fixture: SetupFixture, ids: readonly AgentSetupUnitId[]): (string | undefined)[] {
  const files = unitFiles(fixture);
  return ids.flatMap((id) => files[id].map(read));
}

/** A unit's install record entries: its component ids are the unit's own name, or start with it and a hook's. */
function recordOf(fixture: SetupFixture, id: AgentSetupUnitId): unknown[] {
  const pattern = { codex: /^codex(?!.*Skill)/, "claude-code": /^claude(?!Skill)/ };
  const ids = id === "codex" || id === "claude-code" ? pattern[id] : new RegExp(`^${id}$`);
  return recordEntries(read(fixture.paths.manifest) ?? '{"components":[]}', ids);
}

function write(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

function install(fixture: SetupFixture, extra: Partial<AgentSetupPlanOptions> = {}): AgentSetupPlan {
  const plan = createAgentSetupPlan({ ...fixture.options, ...extra });
  expect(applyAgentSetupPlan(plan).applied).toBe(true);
  return plan;
}

const FOREIGN_CLAUDE = { mcpServers: { "work-intelligence": { command: "someone-else" } } };
const FOREIGN_CODEX = '[mcp_servers.work-intelligence]\ncommand = "someone-else"\n';

/** One row per way a single file can make its unit unwritable. */
const UNIT_CONFLICTS: readonly (readonly [string, AgentSetupUnitId, (fixture: SetupFixture) => void])[] = [
  ["a hand-written Codex registration", "codex", ({ paths }) => write(paths.codexConfig, FOREIGN_CODEX)],
  ["an unreadable Codex hooks file", "codex", ({ paths }) => write(paths.codexHooks, "{")],
  ["a foreign Claude registration", "claude-code", ({ paths }) => writeJson(paths.claudeJson, FOREIGN_CLAUDE)],
  ["an unreadable Claude settings file", "claude-code", ({ paths }) => write(paths.claudeSettings, "{")],
  ...(["codexSkill", "codexLegacySkill", "claudeSkill"] as const).map(
    (id) =>
      [`someone else's ${id}`, id, (fixture: SetupFixture) => write(unitFiles(fixture)[id][0]!, "not ours\n")] as const,
  ),
];

describe("a unit conflict holds back its own unit only", () => {
  it.each(UNIT_CONFLICTS)("%s", (_name, broken, breakIt) => {
    const fixture = createFixture();
    breakIt(fixture);
    const others = UNITS.filter((id) => id !== broken);
    const before = contents(fixture, [broken]);

    const plan = createAgentSetupPlan(fixture.options);

    expect(plan.conflicts).toEqual([]);
    expect(keptUnits(plan).map((unit) => unit.id)).toEqual([broken]);
    expect(writtenUnits(plan).sort()).toEqual([...others].sort());
    expect(applyAgentSetupPlan(plan).applied).toBe(true);
    expect(contents(fixture, [broken])).toEqual(before);
    expect(recordOf(fixture, broken)).toEqual([]);
    for (const id of others) {
      expect(recordOf(fixture, id).length).toBeGreaterThan(0);
      expect(contents(fixture, [id]).every((text) => text !== undefined)).toBe(true);
    }
    const again = createAgentSetupPlan(fixture.options);
    expect(again.mutations).toEqual([]);
    expect(keptUnits(again).map((unit) => unit.id)).toEqual([broken]);
  });

  it("writes the unit once its conflict is resolved, and nothing else again", () => {
    const fixture = createFixture();
    write(fixture.paths.claudeSettings, "{");
    install(fixture);
    rmSync(fixture.paths.claudeSettings);

    const plan = createAgentSetupPlan(fixture.options);

    expect(allConflicts(plan)).toEqual([]);
    expect(writtenUnits(plan)).toEqual(["claude-code"]);
    expect(applyAgentSetupPlan(plan).applied).toBe(true);
    expect(createAgentSetupPlan(fixture.options).mutations).toEqual([]);
  });
});

/** One row per refusal that concerns the whole run. */
const BATCH_CONFLICTS: readonly (readonly [string, (fixture: SetupFixture) => Partial<AgentSetupPlanOptions>])[] = [
  [
    "a missing build artifact",
    ({ options }) => {
      rmSync(join(options.repositoryRoot, "apps", "mcp", "dist", "finalize-reminder.js"));
      return {};
    },
  ],
  [
    "a shipped skill that cannot be read",
    ({ paths }) => {
      rmSync(paths.skillSource);
      return {};
    },
  ],
  [
    "an install record that cannot be read",
    ({ paths }) => {
      write(paths.manifest, "not a record");
      return {};
    },
  ],
  [
    "a record that belongs to other config folders",
    (fixture) => {
      install(fixture);
      return { codexHomeDirectory: join(fixture.temporaryRoot, "another-codex") };
    },
  ],
];

describe("a batch conflict holds back every unit", () => {
  it.each(BATCH_CONFLICTS)("%s", (_name, breakIt) => {
    const fixture = createFixture();
    // A unit conflict as well: it must not turn the refusal into a partial run.
    write(fixture.paths.claudeSettings, "{");
    const extra = breakIt(fixture);
    const before = [...contents(fixture, UNITS), read(fixture.paths.manifest)];

    const plan = createAgentSetupPlan({ ...fixture.options, ...extra });

    expect(plan.conflicts.length).toBeGreaterThan(0);
    expect(applyAgentSetupPlan(plan).applied).toBe(false);
    expect([...contents(fixture, UNITS), read(fixture.paths.manifest)]).toEqual(before);
  });
});

/** Edits made between the preview and the apply that change what a plan made now would do. */
const LATE_EDITS: readonly (readonly [string, (fixture: SetupFixture) => void])[] = [
  ["a file the preview would write", ({ paths }) => write(paths.claudeSettings, '{ "model": "late" }\n')],
  ["a file of the same Agent that needed no write", ({ paths }) => writeJson(paths.claudeJson, FOREIGN_CLAUDE)],
  ["a unit that needed no write", (fixture) => write(unitFiles(fixture).claudeSkill[0]!, "not ours\n")],
];

describe("a preview the files no longer match", () => {
  it.each(LATE_EDITS)("is not current after an edit to %s", (_name, edit) => {
    const fixture = createFixture();
    install(fixture);
    // Only the Claude hooks are left to write, so the other files are read but not written.
    rmSync(fixture.paths.claudeSettings);
    const plan = createAgentSetupPlan(fixture.options);
    expect(plan.mutations.map((mutation) => mutation.path)).toContain(fixture.paths.claudeSettings);
    expect(isPlanCurrent(plan, fixture.options)).toBe(true);

    edit(fixture);

    expect(isPlanCurrent(plan, fixture.options)).toBe(false);
  });
});

describe("removal with a unit left alone", () => {
  it("removes the rest, keeps that unit's files and record, and removes it once it is resolved", () => {
    const fixture = createFixture();
    install(fixture);
    const skill = unitFiles(fixture).claudeSkill[0]!;
    const installed = read(skill)!;
    write(skill, "edited by hand\n");
    const record = recordOf(fixture, "claudeSkill");

    const plan = createAgentSetupPlan(fixture.options, "uninstall");

    expect(plan.conflicts).toEqual([]);
    expect(keptUnits(plan).map((unit) => unit.id)).toEqual(["claudeSkill"]);
    expect(writtenUnits(plan).sort()).toEqual(UNITS.filter((id) => id !== "claudeSkill").sort());
    expect(applyAgentSetupPlan(plan).applied).toBe(true);
    expect(read(skill)).toBe("edited by hand\n");
    expect(recordOf(fixture, "claudeSkill")).toEqual(record);
    for (const id of UNITS.filter((entry) => entry !== "claudeSkill")) expect(recordOf(fixture, id)).toEqual([]);
    expect(createAgentSetupPlan(fixture.options, "uninstall").mutations).toEqual([]);

    write(skill, installed);
    const rest = createAgentSetupPlan(fixture.options, "uninstall");
    expect(applyAgentSetupPlan(rest).applied).toBe(true);
    expect(existsSync(skill)).toBe(false);
    expect(existsSync(fixture.paths.manifest)).toBe(false);
  });
});

/** One row per Agent: one of its two files no longer matches what setup wrote. */
const EDITED_AFTER_SETUP: readonly (readonly ["codex" | "claude-code", (fixture: SetupFixture) => void])[] = [
  ["codex", ({ paths }) => write(paths.codexHooks, "{")],
  ["claude-code", ({ paths }) => write(paths.claudeSettings, "{")],
];

describe("removing an Agent", () => {
  it.each(EDITED_AFTER_SETUP)("leaves both of %s's files when one of them conflicts", (id, breakIt) => {
    const fixture = createFixture();
    install(fixture);
    breakIt(fixture);
    const before = contents(fixture, [id]);
    const record = recordOf(fixture, id);

    const plan = createAgentSetupPlan(fixture.options, "uninstall");

    expect(keptUnits(plan).map((unit) => unit.id)).toEqual([id]);
    expect(applyAgentSetupPlan(plan).applied).toBe(true);
    expect(contents(fixture, [id])).toEqual(before);
    expect(recordOf(fixture, id)).toEqual(record);
  });

  it("removes nothing when the install record cannot be read", () => {
    const fixture = createFixture();
    install(fixture);
    write(fixture.paths.manifest, "not a record");
    const before = contents(fixture, UNITS);

    const plan = createAgentSetupPlan(fixture.options, "uninstall");

    expect(plan.conflicts.length).toBeGreaterThan(0);
    applyAgentSetupPlan(plan);
    expect(contents(fixture, UNITS)).toEqual(before);
    expect(read(fixture.paths.manifest)).toBe("not a record");
  });
});

describe("taking over a checkout registration with another unit in conflict", () => {
  function checkoutClaude(fixture: SetupFixture): AgentSetupPlanOptions {
    const root = fixture.options.repositoryRoot;
    writeJson(fixture.paths.claudeJson, {
      mcpServers: { "work-intelligence": { command: "node", args: [join(root, "apps", "mcp", "dist", "index.js")] } },
    });
    return {
      ...fixture.options,
      platform: process.platform === "win32" ? "win32" : "linux",
      target: {
        kind: "launcher",
        shimPath: join(fixture.temporaryRoot, "bin", "work-intelligence-launcher"),
        skillSourcePath: fixture.paths.skillSource,
      },
      adopt: { repositoryRoots: [root] },
    };
  }

  it("takes over the recognised Agent and leaves the other one as it was", () => {
    const fixture = createFixture();
    const options = checkoutClaude(fixture);
    write(fixture.paths.codexConfig, FOREIGN_CODEX);

    const plan = createAgentSetupPlan(options);

    expect(plan.conflicts).toEqual([]);
    expect(keptUnits(plan).map((unit) => unit.id)).toEqual(["codex"]);
    expect(applyAgentSetupPlan(plan).applied).toBe(true);
    expect(read(fixture.paths.claudeJson)).toContain("work-intelligence-launcher");
    expect(read(fixture.paths.codexConfig)).toBe(FOREIGN_CODEX);
    expect(existsSync(fixture.paths.codexHooks)).toBe(false);
  });

  it("records nothing for an Agent whose takeover is held back by its other file", () => {
    const fixture = createFixture();
    const options = checkoutClaude(fixture);
    const script = JSON.stringify(join(fixture.options.repositoryRoot, "apps", "mcp", "dist", "index.js"));
    write(fixture.paths.codexConfig, `[mcp_servers.work-intelligence]\ncommand = "node"\nargs = [${script}]\n`);
    write(fixture.paths.codexHooks, "{");
    write(fixture.paths.claudeSettings, "{");
    const before = contents(fixture, ["codex", "claude-code"]);

    const plan = createAgentSetupPlan(options);

    expect(keptUnits(plan).map((unit) => unit.id)).toEqual(["codex", "claude-code"]);
    expect(applyAgentSetupPlan(plan).applied).toBe(true);
    expect(contents(fixture, ["codex", "claude-code"])).toEqual(before);
    expect(recordOf(fixture, "codex")).toEqual([]);
    expect(recordOf(fixture, "claude-code")).toEqual([]);
    expect(plan.adopted).toEqual([]);
  });
});

describe("a preview that no longer describes this run", () => {
  it("is refused when only a conflict of the whole run appeared", () => {
    const fixture = createFixture();
    const plan = createAgentSetupPlan(fixture.options);
    expect(isPlanCurrent(plan, fixture.options)).toBe(true);
    rmSync(join(fixture.options.repositoryRoot, "apps", "mcp", "dist", "finalize-reminder.js"));

    expect(isPlanCurrent(plan, fixture.options)).toBe(false);
  });

  it("is refused when only what would be written changed", () => {
    const fixture = createFixture();
    const plan = createAgentSetupPlan(fixture.options);
    write(fixture.paths.skillSource, "# Work Intelligence\n\nA newer skill.\n");

    expect(isPlanCurrent(plan, fixture.options)).toBe(false);
  });
});

describe("a unit counts as kept for hand-written entries only when every reason is one setup never wrote", () => {
  const byUnit = (plan: AgentSetupPlan): [AgentSetupUnitId, boolean][] =>
    keptUnits(plan).map((unit) => [unit.id, unit.keptForHandWritten]);

  it("does when the hand-written registration is the only reason, not when another file is broken too", () => {
    const fixture = createFixture();
    write(fixture.paths.codexConfig, FOREIGN_CODEX);
    expect(byUnit(createAgentSetupPlan(fixture.options))).toEqual([["codex", true]]);

    write(fixture.paths.codexHooks, "{");

    expect(byUnit(createAgentSetupPlan(fixture.options))).toEqual([["codex", false]]);
  });

  it.each([
    [
      "the Codex registration",
      "codex",
      ({ paths }: SetupFixture) =>
        write(paths.codexConfig, read(paths.codexConfig)!.replace('command = "node"', 'command = "mine"')),
    ],
    [
      "the Claude registration",
      "claude-code",
      ({ paths }: SetupFixture) => writeJson(paths.claudeJson, FOREIGN_CLAUDE),
    ],
    [
      "a Claude hook",
      "claude-code",
      ({ paths }: SetupFixture) => {
        const settings = readJson(paths.claudeSettings) as { hooks: { Stop: { hooks: Record<string, string>[] }[] } };
        const hook = settings.hooks.Stop[0]!.hooks[0]!;
        hook.type = "mine";
        hook.command = `true; ${hook.command}`;
        writeJson(paths.claudeSettings, settings);
      },
    ],
  ] as const)("does not once setup had written it: %s", (_name, unit, change) => {
    const fixture = createFixture();
    install(fixture);
    change(fixture);

    expect(byUnit(createAgentSetupPlan(fixture.options))).toEqual([[unit, false]]);
  });
});
