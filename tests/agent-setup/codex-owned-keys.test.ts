import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  applyAgentSetupTransaction,
  createAgentSetupPlan,
  undoAgentSetupOperation,
  type AgentSetupPlan,
} from "@work-intelligence/agent-setup";
import {
  planCodexMcpInstall,
  planCodexMcpRemoval,
  type CodexMcpInstallStep,
} from "../../packages/agent-setup/src/codex-mcp.js";
import { parseManifest } from "../../packages/agent-setup/src/manifest.js";
import { parseTomlDocument } from "../../packages/agent-setup/src/toml.js";
import type { CodexOwnedValues } from "../../packages/agent-setup/src/types.js";
import { createFixture, readJson, removeFixtures, writeJson, type SetupFixture } from "./fixture.js";

const START = "# >>> Work Intelligence setup:agents >>>";
const END = "# <<< Work Intelligence setup:agents <<<";
const SHIM = "/synthetic/app/bin/work-intelligence-launcher";
const OLD = "/synthetic/old-app/bin/work-intelligence-launcher";
const WIN = "C:\\Synthetic\\App\\bin\\work-intelligence-launcher.cmd";
const D: CodexOwnedValues = { command: SHIM, args: ["mcp"] };
const R_OLD: CodexOwnedValues = { command: OLD, args: ["mcp"] };
const HEAD = 'model = "gpt-x"\n\n[features]\nhooks = true\n\n';
const MARKET = '\n[marketplaces.openai-primary-runtime]\nsource_type = "local"\nsource = "/synthetic/runtime"\n';
const APPROVAL = '[mcp_servers.work-intelligence.tools.work_write_overwrite]\napproval_mode = "approve"\n';

type Expect = CodexMcpInstallStep["kind"];
type Check = (step: CodexMcpInstallStep, text: string) => boolean;

function block(command: string, newline = "\n"): string {
  return [
    START,
    "[mcp_servers.work-intelligence]",
    `command = ${JSON.stringify(command)}`,
    'args = ["mcp"]',
    END,
    "",
  ].join(newline);
}

const reportedShape = (command: string): string =>
  `${HEAD}${START}\n[mcp_servers.work-intelligence]\ncommand = ${JSON.stringify(command)}\nargs = ["mcp"]\n${MARKET}`;

const written = (step: CodexMcpInstallStep): string => (step.kind === "write" ? step.next : "");
const keeps =
  (needle: string): Check =>
  (step, text) =>
    (step.kind === "write" ? step.next : text).includes(needle);
const conflictNames =
  (needle: string): Check =>
  (step) =>
    step.kind === "conflict" && step.message.includes(needle);

const other = (): "other" => "other";

function install(text: string, recorded: CodexOwnedValues | undefined, desired = D): CodexMcpInstallStep {
  return planCodexMcpInstall(text, recorded, desired, other, "/synthetic/checkout");
}

function withOwned(text: string, values: CodexOwnedValues): unknown {
  const config = parseTomlDocument(text) as Record<string, Record<string, Record<string, unknown>>>;
  config.mcp_servers ??= {};
  config.mcp_servers["work-intelligence"] = { ...config.mcp_servers["work-intelligence"], ...values };
  return config;
}

// Deterministic, so a failure reproduces: the same seed yields the same files.
function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

function variant(rnd: () => number, command: string, args: string[]): string {
  const pick = <T>(items: readonly T[]): T => items[Math.floor(rnd() * items.length)]!;
  const str = (value: string): string => (rnd() < 0.5 && !value.includes("'") ? `'${value}'` : JSON.stringify(value));
  const space = pick(["", " ", "  "]);
  const array = pick([
    (items: string[]) => `[${items.map(str).join(", ")}]`,
    (items: string[]) => `[ ${items.map(str).join(" , ")} ]`,
    (items: string[]) => `[\n${items.map((item) => `    ${str(item)},\n`).join("")}]`,
  ]);
  const extras = [
    "enabled = true",
    "startup_timeout_sec = 30.0",
    "tool_timeout_sec = 120.0",
    'default_tools_approval_mode = "prompt"',
    'enabled_tools = ["work_recall"]',
    "required = true",
    'cwd = "/synthetic/cwd"',
  ].filter(() => rnd() < 0.3);
  if (rnd() < 0.3) extras.push('tools.work_recall.approval_mode = "approve"');
  const lines = [`command${space}=${space}${str(command)}`, `args${space}=${space}${array(args)}`, ...extras]
    .map((line) => [rnd(), line] as const)
    .sort(([left], [right]) => left - right)
    .map(([, line]) => (rnd() < 0.15 ? `${line} # note` : line));
  const header = pick([
    "[mcp_servers.work-intelligence]",
    '[mcp_servers."work-intelligence"]',
    "[ mcp_servers . work-intelligence ]",
  ]);
  const tables: string[] = [];
  if (rnd() < 0.3) tables.push('[mcp_servers.work-intelligence.env]\nFOO = "bar"');
  if (rnd() < 0.4) tables.push('[mcp_servers.work-intelligence.tools.work_write_overwrite]\napproval_mode = "approve"');
  const before = [
    pick(["", 'model = "m"\n']),
    rnd() < 0.5 ? '[mcp_servers.other]\ncommand = "o"\n' : "",
    rnd() < 0.3 ? `${START}\n` : "",
  ];
  const after = [rnd() < 0.3 ? `${END}\n` : "", rnd() < 0.5 ? MARKET : "", rnd() < 0.3 ? "# trailing comment\n" : ""];
  const text =
    before.join("") +
    `${header}\n${lines.join("\n")}\n` +
    (tables.length ? `\n${tables.join("\n\n")}\n` : "") +
    after.join("");
  return rnd() < 0.25 ? text.replaceAll("\n", "\r\n") : text;
}

function commit(fixture: SetupFixture, mode: "install" | "uninstall" = "install"): AgentSetupPlan {
  const plan = createAgentSetupPlan(fixture.options, mode);
  expect(plan.conflicts).toEqual([]);
  expect(applyAgentSetupTransaction(plan, { journalPath: fixture.paths.journal }).outcome).toBe("committed");
  return plan;
}

const config = (fixture: SetupFixture): string => readFileSync(fixture.paths.codexConfig, "utf8");
const launcherOf = (fixture: SetupFixture): string =>
  join(fixture.options.repositoryRoot, "apps", "mcp", "dist", "launcher.js");

function codexRecord(fixture: SetupFixture): unknown {
  return (readJson(fixture.paths.manifest).components as { id: string }[]).find((entry) => entry.id === "codexMcp");
}

/** Rewrites the manifest's Codex entry the way App 1.7.29 and earlier stored it. */
function recordAsBlock(fixture: SetupFixture, command: string, args: string[]): void {
  const manifest = readJson(fixture.paths.manifest) as { components: Array<Record<string, unknown>> };
  const entry = manifest.components.find((item) => item.id === "codexMcp")!;
  entry.kind = "toml-block";
  entry.expected = [
    START,
    "[mcp_servers.work-intelligence]",
    `command = ${JSON.stringify(command)}`,
    `args = [${args.map((item) => JSON.stringify(item)).join(", ")}]`,
    END,
    "",
  ].join("\n");
  writeJson(fixture.paths.manifest, manifest);
}

afterEach(removeFixtures);

describe("Codex MCP ownership by key path: install corpus", () => {
  const cases: Array<[string, string, CodexOwnedValues | undefined, Expect, Check?, CodexOwnedValues?]> = [
    [
      "01 reported shape: END marker gone, Codex marketplaces table after",
      reportedShape(SHIM),
      D,
      "keep",
      keeps(MARKET),
    ],
    ["02 untouched block", HEAD + block(SHIM), D, "keep"],
    [
      "03 old App path recorded, update and drop the markers",
      HEAD + block(OLD) + MARKET,
      R_OLD,
      "write",
      (step) =>
        written(step).includes(JSON.stringify(SHIM)) &&
        written(step).includes(MARKET) &&
        !written(step).includes(START),
    ],
    ["04 approvals table inside the block", HEAD + block(SHIM).replace(END, `\n${APPROVAL}${END}`), D, "keep"],
    [
      "05 old path and approvals inside the block",
      HEAD + block(OLD).replace(END, `\n${APPROVAL}${END}`),
      R_OLD,
      "write",
      keeps(APPROVAL),
    ],
    [
      "06 approval written as a dotted key",
      `${HEAD}[mcp_servers.work-intelligence]\ncommand = ${JSON.stringify(OLD)}\nargs = ["mcp"]\ntools.work_recall.approval_mode = "approve"\n`,
      R_OLD,
      "write",
      keeps('tools.work_recall.approval_mode = "approve"'),
    ],
    [
      "07 Codex re-serialisation: literal string, array layout, key order, extra keys, env table",
      `${HEAD}[mcp_servers.work-intelligence]\nargs = [\n  'mcp',\n]\ncommand = '${SHIM}'\nenabled = true\nstartup_timeout_sec = 20.0\ndefault_tools_approval_mode = "prompt"\n\n[mcp_servers.work-intelligence.env]\nFOO = "bar"\n`,
      D,
      "keep",
    ],
    [
      "08 same as 07 with an old path",
      `${HEAD}[mcp_servers.work-intelligence]\nargs = [\n  'mcp',\n]\ncommand = '${OLD}'\nenabled = true\nstartup_timeout_sec = 20.0\n\n[mcp_servers.work-intelligence.env]\nFOO = "bar"\n`,
      R_OLD,
      "write",
      (step) =>
        written(step).includes("startup_timeout_sec = 20.0") &&
        written(step).includes('FOO = "bar"') &&
        written(step).includes("'mcp',"),
    ],
    [
      "09 Windows path rewritten as a literal string",
      `[mcp_servers.work-intelligence]\ncommand = '${WIN}'\nargs = ["mcp"]\n`,
      { command: WIN, args: ["mcp"] },
      "keep",
      undefined,
      { command: WIN, args: ["mcp"] },
    ],
    ["10 CRLF untouched", (HEAD + block(SHIM)).replaceAll("\n", "\r\n"), D, "keep"],
    [
      "11 CRLF with an old path",
      (HEAD + block(OLD) + MARKET).replaceAll("\n", "\r\n"),
      R_OLD,
      "write",
      (step) => !/[^\r]\n/.test(written(step)),
    ],
    [
      "12 both markers gone, table moved",
      `[mcp_servers.work-intelligence]\ncommand = ${JSON.stringify(SHIM)}\nargs = ["mcp"]\n\n${HEAD}`,
      D,
      "keep",
    ],
    [
      "13 only the END marker left",
      `[mcp_servers.work-intelligence]\ncommand = ${JSON.stringify(SHIM)}\nargs = ["mcp"]\n${END}\n`,
      D,
      "keep",
    ],
    [
      "14 user changed command",
      HEAD + block("/synthetic/my-own/launcher"),
      R_OLD,
      "conflict",
      conflictNames("mcp_servers.work-intelligence.command 已在設定後被修改"),
    ],
    [
      "15 user added an argument",
      HEAD + block(SHIM).replace('["mcp"]', '["mcp", "--verbose"]'),
      D,
      "conflict",
      conflictNames("mcp_servers.work-intelligence.args 已在設定後被修改"),
    ],
    ["16 registration deleted, added back", HEAD, D, "write", (step) => written(step).endsWith('args = ["mcp"]\n')],
    [
      "17 only approvals left, the table goes before them",
      HEAD + APPROVAL,
      D,
      "write",
      (step) => written(step).indexOf("command =") < written(step).indexOf(".tools."),
    ],
    [
      "18 inline table already right",
      `[mcp_servers]\nwork-intelligence = { command = ${JSON.stringify(SHIM)}, args = ["mcp"] }\n`,
      D,
      "keep",
    ],
    [
      "19 inline table needing a rewrite is refused",
      `[mcp_servers]\nwork-intelligence = { command = ${JSON.stringify(OLD)}, args = ["mcp"] }\n`,
      R_OLD,
      "conflict",
      conflictNames("無法安全改寫"),
    ],
    [
      "20 dotted keys under [mcp_servers]",
      `[mcp_servers]\nwork-intelligence.command = ${JSON.stringify(OLD)}\nwork-intelligence.args = ["mcp"]\n"other".command = "x"\n`,
      R_OLD,
      "write",
      keeps('"other".command = "x"'),
    ],
    [
      "21 quoted header",
      `[mcp_servers."work-intelligence"]\ncommand = ${JSON.stringify(OLD)}\nargs = ["mcp"]\n`,
      R_OLD,
      "write",
    ],
    [
      "22 config.toml does not parse",
      `${HEAD}[mcp_servers.work-intelligence\ncommand = 1\n`,
      D,
      "conflict",
      conflictNames("無法解析"),
    ],
    [
      "23 mcp_servers is a root inline table",
      'mcp_servers = { other = { command = "x" } }\n',
      undefined,
      "conflict",
      conflictNames("無法安全改寫"),
    ],
    [
      "24 no record, hand-written entry already right",
      `${HEAD}[mcp_servers.work-intelligence]\ncommand = ${JSON.stringify(SHIM)}\nargs = ["mcp"]\ncwd = "/synthetic/elsewhere"\n`,
      undefined,
      "keep",
      (step) => step.kind === "keep" && !step.owned,
    ],
    [
      "25 no record, hand-written entry points elsewhere",
      `${HEAD}[mcp_servers.work-intelligence]\ncommand = "node"\nargs = ["/synthetic/checkout/apps/mcp/dist/launcher.js"]\n`,
      undefined,
      "conflict",
      conflictNames("已有手動寫的"),
    ],
    [
      "26 other servers and comments untouched",
      `# mine\n[mcp_servers.other]\ncommand = "x" # keep\n\n${block(OLD)}# tail\n`,
      R_OLD,
      "write",
      (step) =>
        written(step).startsWith('# mine\n[mcp_servers.other]\ncommand = "x" # keep\n') &&
        written(step).endsWith("# tail\n"),
    ],
    [
      "27 trailing comment after the value",
      `[mcp_servers.work-intelligence]\ncommand = ${JSON.stringify(OLD)} # app\nargs = ["mcp"]\n`,
      R_OLD,
      "write",
      keeps(" # app\n"),
    ],
    [
      "28 header without args gets args",
      `[mcp_servers.work-intelligence]\ncommand = ${JSON.stringify(SHIM)}\nenabled = false\n`,
      D,
      "write",
      keeps("enabled = false"),
    ],
    ["29 empty file", "", undefined, "write"],
    ["30 no newline at the end", HEAD.trimEnd(), undefined, "write"],
  ];

  it.each(cases)("%s", (_name, text, recorded, expected, check, desired = D) => {
    const step = install(text, recorded, desired);
    expect(step.kind).toBe(expected);
    if (check) expect(check(step, text)).toBe(true);
    if (step.kind !== "write") return;
    // Only the owned keys changed, and a second run changes nothing.
    expect(parseTomlDocument(step.next)).toEqual(withOwned(text, D));
    expect(install(step.next, D)).toEqual({ kind: "keep", owned: true });
  });
});

describe("Codex MCP ownership by key path: removal corpus", () => {
  it.each([
    ["U1 untouched block goes back to the file before setup", HEAD + block(SHIM), D, "remove", HEAD],
    ["U2 reported shape keeps the marketplaces table", reportedShape(SHIM), D, "remove", HEAD + MARKET.trimStart()],
    [
      "U3 approvals go with the server",
      `${HEAD}${block(SHIM)}${APPROVAL}\n[other]\na = 1\n`,
      D,
      "remove",
      `${HEAD}[other]\na = 1\n`,
    ],
    ["U4 command changed, kept", HEAD + block("/synthetic/mine"), D, "keep", undefined],
    [
      "U5 dotted form under [mcp_servers]",
      `[mcp_servers]\nwork-intelligence.command = ${JSON.stringify(SHIM)}\nwork-intelligence.args = ["mcp"]\n`,
      D,
      "remove",
      "",
    ],
    ["U6 nothing of ours left", HEAD + APPROVAL, D, "gone", undefined],
  ] as const)("%s", (_name, text, recorded, kind, result) => {
    const step = planCodexMcpRemoval(text, recorded);
    expect(step.kind).toBe(kind);
    if (step.kind === "remove") expect(step.next).toBe(result);
    if (step.kind === "keep") expect(step.message).toContain("mcp_servers.work-intelligence.command");
  });
});

describe("Codex MCP ownership by key path: random re-serialisations", () => {
  const N = 400;

  it("never reports a conflict or writes for an unchanged registration, with or without a record", () => {
    const rnd = random(20261205);
    for (let index = 0; index < N; index += 1) {
      const text = variant(rnd, SHIM, ["mcp"]);
      expect(install(text, D), text).toEqual({ kind: "keep", owned: true });
      expect(install(text, undefined).kind, text).toBe("keep");
    }
  });

  it("updates a recorded old value in place, changes nothing else, and is idempotent", () => {
    const rnd = random(681);
    for (let index = 0; index < N; index += 1) {
      const text = variant(rnd, OLD, ["mcp"]);
      const step = install(text, R_OLD);
      expect(step.kind, text).toBe("write");
      expect(parseTomlDocument(written(step)), text).toEqual(withOwned(text, D));
      expect(install(written(step), D), text).toEqual({ kind: "keep", owned: true });
    }
  });

  it("always refuses a value that is neither the recorded nor the desired one", () => {
    const rnd = random(1730);
    for (let index = 0; index < N; index += 1) {
      const text =
        rnd() < 0.5
          ? variant(rnd, ["/synthetic/mine", `${SHIM}2`, "node"][index % 3]!, ["mcp"])
          : variant(rnd, SHIM, [["mcp", "-v"], [], ["MCP"], ["mcp "]][index % 4]!);
      expect(install(text, rnd() < 0.5 ? D : R_OLD).kind, text).toBe("conflict");
    }
  });

  it("removes an unchanged registration with everything under it and leaves the rest parsed the same", () => {
    const rnd = random(730);
    for (let index = 0; index < N; index += 1) {
      const text = variant(rnd, SHIM, ["mcp"]);
      const step = planCodexMcpRemoval(text, D);
      expect(step.kind, text).toBe("remove");
      const before = parseTomlDocument(text) as { mcp_servers: Record<string, unknown> };
      delete before.mcp_servers["work-intelligence"];
      if (!Object.keys(before.mcp_servers).length) delete (before as Record<string, unknown>).mcp_servers;
      expect(parseTomlDocument(step.kind === "remove" ? step.next : ""), text).toEqual(before);
    }
  });
});

describe("Codex MCP ownership by key path: setting up Agents", () => {
  it("accepts the reported config.toml, leaves it untouched and still writes the skills and the record (acceptance 1)", () => {
    const fixture = createFixture();
    commit(fixture);
    const launcher = launcherOf(fixture);
    recordAsBlock(fixture, "node", [launcher]);
    const reported = `# prefs\nmodel = "fixture-model"\n${START}\n[mcp_servers.work-intelligence]\ncommand = "node"\nargs = [${JSON.stringify(launcher)}]\n${MARKET}`;
    writeFileSync(fixture.paths.codexConfig, reported);
    writeFileSync(fixture.paths.skillSource, "# Work Intelligence\n\nFixture skill v2.\n");

    const plan = commit(fixture);

    expect(plan.mutations.some((mutation) => mutation.path === fixture.paths.codexConfig)).toBe(false);
    expect(config(fixture)).toBe(reported);
    expect(readFileSync(fixture.paths.codexSkill, "utf8")).toContain("Fixture skill v2.");
    expect(codexRecord(fixture)).toEqual({
      id: "codexMcp",
      kind: "toml-keys",
      expected: { command: "node", args: [launcher] },
    });
    expect(createAgentSetupPlan(fixture.options).mutations).toEqual([]);
  });

  it.each([
    [
      "literal strings and a multi-line array",
      (launcher: string) =>
        `[mcp_servers.work-intelligence]\nargs = [\n  ${JSON.stringify(launcher)},\n]\ncommand = 'node'\n`,
    ],
    [
      "CRLF, comments and no markers",
      (launcher: string) =>
        `# mine\r\n[mcp_servers."work-intelligence"] # Codex\r\ncommand = "node"\r\nargs = [${JSON.stringify(launcher)}]\r\n`,
    ],
    [
      "extra keys, a dotted approval and an approvals table",
      (launcher: string) =>
        `[mcp_servers.work-intelligence]\ncommand = "node"\nargs = [${JSON.stringify(launcher)}]\nenabled = true\ntools.work_recall.approval_mode = "approve"\n\n${APPROVAL}`,
    ],
  ])("leaves a re-serialised registration with %s untouched (acceptance 2, 3, 6)", (_name, shape) => {
    const fixture = createFixture();
    commit(fixture);
    const text = shape(launcherOf(fixture));
    writeFileSync(fixture.paths.codexConfig, text);

    const plan = createAgentSetupPlan(fixture.options);

    expect(plan.conflicts).toEqual([]);
    expect(plan.mutations).toEqual([]);
  });

  it("updates the recorded old values in place, keeps Codex's keys and reads an old record (acceptance 3, 4, 6, 8)", () => {
    const fixture = createFixture();
    commit(fixture);
    const oldLauncher = "/synthetic/old-checkout/apps/mcp/dist/launcher.js";
    recordAsBlock(fixture, "node", [oldLauncher]);
    const text = `# prefs\n${START}\n[mcp_servers.work-intelligence]\ncommand = 'node'\nargs = ['${oldLauncher}']\nstartup_timeout_sec = 20.0\n\n${APPROVAL}${MARKET}`;
    writeFileSync(fixture.paths.codexConfig, text);

    commit(fixture);

    const launcher = launcherOf(fixture);
    expect(config(fixture)).toBe(
      text.replace(`${START}\n`, "").replace(`args = ['${oldLauncher}']`, `args = [${JSON.stringify(launcher)}]`),
    );
    expect(codexRecord(fixture)).toEqual({
      id: "codexMcp",
      kind: "toml-keys",
      expected: { command: "node", args: [launcher] },
    });
    expect(createAgentSetupPlan(fixture.options).mutations).toEqual([]);
  });

  it.each([
    ["command", (text: string) => text.replace('command = "node"', 'command = "/synthetic/my-node"')],
    ["args", (text: string) => text.replace(/args = \[(.*)\]/, 'args = [$1, "--verbose"]')],
  ])("refuses a registration whose %s was changed and names that key (acceptance 5)", (key, edit) => {
    const fixture = createFixture();
    commit(fixture);
    const text = edit(config(fixture));
    writeFileSync(fixture.paths.codexConfig, text);

    const plan = createAgentSetupPlan(fixture.options);

    expect(plan.conflicts).toEqual([
      `Codex config.toml 的 mcp_servers.work-intelligence.${key} 已在設定後被修改；保留且拒絕覆寫。`,
    ]);
    expect(config(fixture)).toBe(text);
  });

  it("removes the whole server with Codex's approvals and nothing else, or keeps a changed one (acceptance 7)", () => {
    const fixture = createFixture();
    commit(fixture);
    const installed = config(fixture);
    writeFileSync(fixture.paths.codexConfig, `${installed}\n${APPROVAL}${MARKET}`);

    commit(fixture, "uninstall");

    expect(config(fixture)).toBe(`# prefs\nmodel = "fixture-model"\n${MARKET.trimStart()}`);

    const changed = createFixture();
    commit(changed);
    const edited = config(changed).replace('command = "node"', 'command = "/synthetic/my-node"');
    writeFileSync(changed.paths.codexConfig, edited);
    const removal = createAgentSetupPlan(changed.options, "uninstall");
    expect(removal.conflicts).toContain(
      "Codex config.toml 的 mcp_servers.work-intelligence.command 已在設定後被修改；保留且不解除安裝。",
    );
  });

  it("undoes a setup by taking out only the owned keys and keeps what Codex added since", () => {
    const fixture = createFixture();
    commit(fixture);
    const installed = config(fixture);
    writeFileSync(
      fixture.paths.codexConfig,
      installed.replace(
        "[mcp_servers.work-intelligence]\n",
        "[mcp_servers.work-intelligence]\nstartup_timeout_sec = 20.0\n",
      ) + `\n${APPROVAL}`,
    );

    const result = undoAgentSetupOperation(fixture.paths.journal, { homeDirectory: fixture.options.homeDirectory });

    expect(result.status).toBe("undone");
    expect(parseTomlDocument(config(fixture))).toEqual({
      model: "fixture-model",
      mcp_servers: {
        "work-intelligence": {
          startup_timeout_sec: 20,
          tools: { work_write_overwrite: { approval_mode: "approve" } },
        },
      },
    });
  });
});

describe("Codex MCP record migration (acceptance 8)", () => {
  const manifest = (components: unknown[]): Buffer => Buffer.from(JSON.stringify({ version: 2, components }));

  it("reads an old block record as its command and args and keeps the adopted flag", () => {
    const parsed = parseManifest(
      manifest([{ id: "codexMcp", kind: "toml-block", expected: block(SHIM), adopted: true }]),
    );
    expect(parsed.conflict).toBeUndefined();
    expect(parsed.manifest.components).toEqual([{ id: "codexMcp", kind: "toml-keys", expected: D, adopted: true }]);
  });

  it("treats an old block that no longer parses as no record", () => {
    const parsed = parseManifest(manifest([{ id: "codexMcp", kind: "toml-block", expected: "[mcp_servers\n" }]));
    expect(parsed.conflict).toBeUndefined();
    expect(parsed.manifest.components).toEqual([]);
  });

  it("refuses a new record whose values are not a command and string args", () => {
    const parsed = parseManifest(
      manifest([{ id: "codexMcp", kind: "toml-keys", expected: { command: SHIM, args: [1] } }]),
    );
    expect(parsed.conflict).toContain("未知項目");
  });
});
