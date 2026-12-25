import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  applyAgentSetupTransaction,
  createAgentSetupPlan,
  undoAgentSetupOperation,
  type AgentSetupPlan,
  type AgentSetupPlanOptions,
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
import { allConflicts, unitConflicts } from "./conflicts.js";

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
  return planCodexMcpInstall(text, recorded, desired, other, "/synthetic/checkout", {}, "zh-TW");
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
  expect(allConflicts(plan)).toEqual([]);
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
    [
      "31 no record, a table with keys but no command is hand-written, never claimed",
      `${HEAD}[mcp_servers.work-intelligence]\nenabled = false\nstartup_timeout_sec = 20.0\n\n${APPROVAL}`,
      undefined,
      "conflict",
      (step) =>
        step.kind === "conflict" &&
        step.message ===
          "Codex config.toml 已有手動寫的 mcp_servers.work-intelligence，其中 缺少 command、args；保留且拒絕覆寫。",
    ],
    [
      "31b no record, only Codex's tool approvals left: filled and owned",
      `${HEAD}${APPROVAL}`,
      undefined,
      "write",
      (step) => step.kind === "write" && step.owned && keeps(APPROVAL)(step, ""),
    ],
    [
      "31c no record, only an inline env table",
      `[mcp_servers.work-intelligence]\nenv = { WORK_INTELLIGENCE_DB = "/elsewhere/other.sqlite" }\n`,
      undefined,
      "conflict",
      conflictNames("缺少 command、args"),
    ],
    [
      "31d no record, args already the App's but no command",
      `[mcp_servers.work-intelligence]\nargs = ["mcp"]\n`,
      undefined,
      "conflict",
      conflictNames("缺少 command；"),
    ],
    [
      "32 no record, a url server",
      `[mcp_servers.work-intelligence]\nurl = "http://127.0.0.1:9/mcp"\n`,
      undefined,
      "conflict",
      conflictNames("mcp_servers.work-intelligence 用 url 連線"),
    ],
    [
      "33 recorded, then switched to url: no command or args are added next to it",
      `[mcp_servers.work-intelligence]\nurl = "http://127.0.0.1:9/mcp"\n`,
      D,
      "conflict",
      conflictNames("mcp_servers.work-intelligence 用 url 連線"),
    ],
    [
      "34 no record, args missing is named as missing, not as different",
      `[mcp_servers.work-intelligence]\ncommand = ${JSON.stringify(SHIM)}\nenv = { A = "b" }\n`,
      undefined,
      "conflict",
      (step) =>
        step.kind === "conflict" &&
        step.message ===
          "Codex config.toml 已有手動寫的 mcp_servers.work-intelligence，其中 缺少 args；保留且拒絕覆寫。",
    ],
    [
      "35 byte order mark before the first header",
      `\uFEFF${block(OLD)}${MARKET}`,
      R_OLD,
      "write",
      (step) => written(step).startsWith("\uFEFF[mcp_servers.work-intelligence]\n"),
    ],
    [
      "36 integers above 2^53 elsewhere in the file",
      `big = 9223372036854775807\nodd = 9007199254740993\n${block(OLD)}`,
      R_OLD,
      "write",
      keeps("big = 9223372036854775807\nodd = 9007199254740993\n"),
    ],
    ["37 integers above 2^53, already right", `big = 9223372036854775807\n${block(SHIM)}`, D, "keep"],
    [
      "38 recorded, the user points MCP at another database",
      `${block(SHIM)}env = { WORK_INTELLIGENCE_DB = "/elsewhere/other.sqlite" }\n`,
      D,
      "conflict",
      (step) =>
        step.kind === "conflict" &&
        step.message ===
          "Codex config.toml 的 mcp_servers.work-intelligence.env.WORK_INTELLIGENCE_DB 讓 MCP 不使用 App 的資料庫，hooks 仍用 App 的資料庫；保留且拒絕覆寫。",
    ],
    [
      "39 recorded old path with an env table selecting the config directory and home",
      `${block(OLD)}\n[mcp_servers.work-intelligence.env]\nWORK_INTELLIGENCE_HOME = "/synthetic/checkout"\nWORK_INTELLIGENCE_CONFIG_DIR = "/synthetic/config"\nFOO = "bar"\n`,
      R_OLD,
      "conflict",
      conflictNames(
        "mcp_servers.work-intelligence.env.WORK_INTELLIGENCE_HOME、mcp_servers.work-intelligence.env.WORK_INTELLIGENCE_CONFIG_DIR",
      ),
    ],
    [
      "40 a blank database variable selects nothing, like the launcher",
      `${block(SHIM)}env = { WORK_INTELLIGENCE_DB = "  ", FOO = "bar" }\n`,
      D,
      "keep",
    ],
  ];

  it("names a database variable on a hand-written launcher registration, and only under the App's database", () => {
    const text = `${block(SHIM)}env = { WORK_INTELLIGENCE_DB = "/elsewhere/other.sqlite" }\n`;
    const launcher = (): "launcher" => "launcher";
    const step = planCodexMcpInstall(text, undefined, D, launcher, "/synthetic/checkout", {}, "zh-TW");
    expect(step.kind === "conflict" && step.message).toContain("env.WORK_INTELLIGENCE_DB 讓 MCP 不使用 App 的資料庫");
    expect(planCodexMcpInstall(text, undefined, D, launcher, "/synthetic/checkout", undefined, "zh-TW")).toMatchObject({
      kind: "keep",
      owned: false,
    });
    expect(planCodexMcpInstall(text, D, D, other, "/synthetic/checkout", undefined, "zh-TW")).toEqual({
      kind: "keep",
      owned: true,
      actions: [],
    });
  });

  it.each(cases)("%s", (_name, text, recorded, expected, check, desired = D) => {
    const step = install(text, recorded, desired);
    expect(step.kind).toBe(expected);
    if (check) expect(check(step, text)).toBe(true);
    if (step.kind !== "write") return;
    // Only the owned keys changed, and a second run changes nothing.
    expect(parseTomlDocument(step.next)).toEqual(withOwned(text, D));
    expect(install(step.next, D)).toEqual({ kind: "keep", owned: true, actions: [] });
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
    [
      "U7 a server inside a root inline table is reported, never passed off as removed",
      `model = "m"\nmcp_servers = { work-intelligence = { command = ${JSON.stringify(SHIM)}, args = ["mcp"] } }\n`,
      D,
      "keep",
      "無法安全移除",
    ],
    ["U8 byte order mark stays", `\uFEFF${HEAD}${block(SHIM)}`, D, "remove", `\uFEFF${HEAD}`],
    [
      "U9 keys Codex added, such as enabled = false, go with the server",
      `${HEAD}${block(SHIM).replace('args = ["mcp"]\n', 'args = ["mcp"]\nenabled = false\n')}`,
      D,
      "remove",
      HEAD,
    ],
    [
      "U10 a deleted command is missing, not changed: the server still goes",
      `${HEAD}[mcp_servers.work-intelligence]\nargs = ["mcp"]\nenabled = false\n`,
      D,
      "remove",
      HEAD,
    ],
    [
      "U11 a deleted command with changed args names only args",
      `${HEAD}[mcp_servers.work-intelligence]\nargs = ["mcp", "--verbose"]\n`,
      D,
      "keep",
      "Codex config.toml 的 mcp_servers.work-intelligence.args 已在設定後被修改；保留且不解除安裝。",
    ],
  ] as const)("%s", (_name, text, recorded, kind, result) => {
    const step = planCodexMcpRemoval(text, recorded, "zh-TW");
    expect(step.kind).toBe(kind);
    if (step.kind === "remove") expect(step.next).toBe(result);
    if (step.kind === "keep") expect(step.message).toContain(result ?? "mcp_servers.work-intelligence.command");
  });
});

describe("Codex MCP ownership by key path: random re-serialisations", () => {
  const N = 400;

  it("never reports a conflict or writes for an unchanged registration, with or without a record", () => {
    const rnd = random(20261205);
    for (let index = 0; index < N; index += 1) {
      const text = variant(rnd, SHIM, ["mcp"]);
      expect(install(text, D), text).toEqual({ kind: "keep", owned: true, actions: [] });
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
      expect(install(written(step), D), text).toEqual({ kind: "keep", owned: true, actions: [] });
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
      const step = planCodexMcpRemoval(text, D, "zh-TW");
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

    expect(allConflicts(plan)).toEqual([]);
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

    expect(unitConflicts(plan)).toEqual([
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

    // The blank line Codex put before its own table stays (round-3 red team L2).
    expect(config(fixture)).toBe(`# prefs\nmodel = "fixture-model"\n${MARKET}`);

    const changed = createFixture();
    commit(changed);
    const edited = config(changed).replace('command = "node"', 'command = "/synthetic/my-node"');
    writeFileSync(changed.paths.codexConfig, edited);
    const removal = createAgentSetupPlan(changed.options, "uninstall");
    expect(unitConflicts(removal)).toContain(
      "Codex config.toml 的 mcp_servers.work-intelligence.command 已在設定後被修改；保留且不解除安裝。",
    );
  });

  it("undoes a setup with the uninstall rule: the whole server goes, with what Codex added since", () => {
    const fixture = createFixture();
    const before = readFileSync(fixture.paths.codexConfig, "utf8");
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
    expect(config(fixture)).toBe(before);
  });

  it("keeps the blank line Codex put before its own table when undo takes out a fresh registration (round-3 red team L2)", () => {
    for (const newline of ["\n", "\r\n"]) {
      const fixture = createFixture();
      const before = `model = "m"${newline}`;
      writeFileSync(fixture.paths.codexConfig, before);
      commit(fixture);
      writeFileSync(fixture.paths.codexConfig, config(fixture) + MARKET.replaceAll("\n", newline));

      expect(
        undoAgentSetupOperation(fixture.paths.journal, { homeDirectory: fixture.options.homeDirectory }).status,
      ).toBe("undone");
      expect(config(fixture)).toBe(before + MARKET.replaceAll("\n", newline));
    }
  });

  it("never leaves a server with no command: Codex disables it, undo, then setting up again works", () => {
    const fixture = createFixture();
    commit(fixture);
    writeFileSync(
      fixture.paths.codexConfig,
      config(fixture).replace(
        "[mcp_servers.work-intelligence]\n",
        "[mcp_servers.work-intelligence]\nenabled = false\n",
      ),
    );

    expect(
      undoAgentSetupOperation(fixture.paths.journal, { homeDirectory: fixture.options.homeDirectory }).status,
    ).toBe("undone");
    const server = (parseTomlDocument(config(fixture)) as { mcp_servers?: Record<string, unknown> }).mcp_servers?.[
      "work-intelligence"
    ];
    expect(server).toBeUndefined();

    commit(fixture);
    expect(parseTomlDocument(config(fixture))).toMatchObject({
      mcp_servers: { "work-intelligence": { command: "node", args: [launcherOf(fixture)] } },
    });
    expect(createAgentSetupPlan(fixture.options).mutations).toEqual([]);
  });

  it.each([
    [
      "enabled = false and an env table",
      'model = "m"\n[mcp_servers.work-intelligence]\nenabled = false\n[mcp_servers.work-intelligence.env]\nWORK_INTELLIGENCE_DB = "/elsewhere/other.sqlite"\n',
      "缺少 command、args",
    ],
    [
      "only an inline env",
      'model = "m"\n[mcp_servers.work-intelligence]\nenv = { WORK_INTELLIGENCE_DB = "/elsewhere/other.sqlite" }\n',
      "缺少 command、args",
    ],
    ["the App's args without command", "", "缺少 command；"],
  ])(
    "never claims a hand-written table with no command when there is no record: %s (round-2 red team M1)",
    (_name, seeded, message) => {
      const fixture = createFixture();
      const text =
        seeded || `model = "m"\n[mcp_servers.work-intelligence]\nargs = [${JSON.stringify(launcherOf(fixture))}]\n`;
      writeFileSync(fixture.paths.codexConfig, text);

      const plan = createAgentSetupPlan(fixture.options);

      expect(unitConflicts(plan).join("\n")).toContain(`已有手動寫的 mcp_servers.work-intelligence，其中 ${message}`);
      expect(config(fixture)).toBe(text);
      expect(existsSync(fixture.paths.manifest)).toBe(false);
    },
  );

  it("fills a server Codex left with only tool approvals, and undo brings the approvals back (round-2 red team L5)", () => {
    const fixture = createFixture();
    const leftover = `model = "m"\n\n${APPROVAL}`;
    writeFileSync(fixture.paths.codexConfig, leftover);

    commit(fixture);

    expect(parseTomlDocument(config(fixture))).toMatchObject({
      mcp_servers: { "work-intelligence": { command: "node", args: [launcherOf(fixture)] } },
    });
    expect(codexRecord(fixture)).toMatchObject({ id: "codexMcp", kind: "toml-keys" });
    expect(
      undoAgentSetupOperation(fixture.paths.journal, { homeDirectory: fixture.options.homeDirectory }).status,
    ).toBe("undone");
    expect(config(fixture)).toBe(leftover);
  });

  it("never deletes a server that existed before setup: after a later edit, undo needs a manual fix (round-2 red team M1, L5)", () => {
    const fixture = createFixture();
    const leftover = `model = "m"\n\n${APPROVAL}`;
    writeFileSync(fixture.paths.codexConfig, leftover);
    commit(fixture);
    const edited = `${config(fixture)}${MARKET}`;
    writeFileSync(fixture.paths.codexConfig, edited);

    const result = undoAgentSetupOperation(fixture.paths.journal, { homeDirectory: fixture.options.homeDirectory });

    expect(result.status).toBe("needs-manual-repair");
    expect(config(fixture)).toBe(edited);
  });

  it("refuses an App registration that selects another database, with or without a record (round-2 red team L1)", () => {
    const fixture = createFixture();
    const windows = process.platform === "win32";
    const options = {
      ...fixture.options,
      platform: windows ? ("win32" as const) : ("linux" as const),
      target: {
        kind: "launcher" as const,
        shimPath: windows ? WIN : SHIM,
        skillSourcePath: fixture.paths.skillSource,
      },
    };
    const installed = createAgentSetupPlan(options);
    expect(allConflicts(installed)).toEqual([]);
    expect(applyAgentSetupTransaction(installed, { journalPath: fixture.paths.journal }).outcome).toBe("committed");
    const message =
      "Codex config.toml 的 mcp_servers.work-intelligence.env.WORK_INTELLIGENCE_DB 讓 MCP 不使用 App 的資料庫，hooks 仍用 App 的資料庫；保留且拒絕覆寫。";
    const pinned = `${config(fixture)}env = { WORK_INTELLIGENCE_DB = "/elsewhere/other.sqlite" }\n`;
    writeFileSync(fixture.paths.codexConfig, pinned);

    expect(unitConflicts(createAgentSetupPlan(options))).toEqual([message]);
    expect(config(fixture)).toBe(pinned);

    rmSync(fixture.paths.manifest);
    expect(unitConflicts(createAgentSetupPlan(options))).toEqual([message]);
  });

  it("uninstalls a server whose command was deleted but whose args are still the App's (round-2 red team L3)", () => {
    const fixture = createFixture();
    commit(fixture);
    const withoutCommand = config(fixture).replace('command = "node"\n', "");
    expect(withoutCommand).not.toContain("command =");
    writeFileSync(fixture.paths.codexConfig, withoutCommand);

    commit(fixture, "uninstall");

    expect(config(fixture)).not.toContain("work-intelligence");
  });

  it("refuses to uninstall a server inside a root inline table and keeps the record", () => {
    const fixture = createFixture();
    commit(fixture);
    const text = `model = "m"\nmcp_servers = { work-intelligence = { command = "node", args = [${JSON.stringify(launcherOf(fixture))}] } }\n`;
    writeFileSync(fixture.paths.codexConfig, text);

    const plan = createAgentSetupPlan(fixture.options, "uninstall");

    expect(unitConflicts(plan)).toEqual([
      "Codex config.toml 的 mcp_servers.work-intelligence 寫法無法安全移除；保留且不解除安裝。",
    ]);
    expect(config(fixture)).toBe(text);
    expect(codexRecord(fixture)).toMatchObject({ id: "codexMcp", kind: "toml-keys" });
  });
});

describe("Codex MCP: a WORK_INTELLIGENCE_DB that is the App's database (round-3 red team H1)", () => {
  afterEach(removeFixtures);

  function appFixture(): { fixture: SetupFixture; database: string; options: AgentSetupPlanOptions } {
    const fixture = createFixture();
    const database = join(fixture.options.repositoryRoot, "data", "work-intelligence.sqlite");
    mkdirSync(join(fixture.options.repositoryRoot, "data"), { recursive: true });
    writeFileSync(database, "");
    const windows = process.platform === "win32";
    const options: AgentSetupPlanOptions = {
      ...fixture.options,
      platform: windows ? "win32" : "linux",
      target: { kind: "launcher", shimPath: windows ? WIN : SHIM, skillSourcePath: fixture.paths.skillSource },
      appDatabasePath: database,
    };
    return { fixture, database, options };
  }

  function launcherBlock(shim: string, env: string): string {
    return [
      START,
      "[mcp_servers.work-intelligence]",
      `command = ${JSON.stringify(shim)}`,
      'args = ["mcp"]',
      env,
      END,
      "",
    ].join("\n");
  }

  /**
   * Captured from the real code: App 1.6.54–1.6.60 (36e298f3) adopting a checkout registration with the App's
   * database wrote this block and record, and a 1.7.29 (90530c5f) setup afterwards left both byte for byte.
   */
  function seedOldAdoption(fixture: SetupFixture, shim: string, database: string): string {
    const block = launcherBlock(shim, `env = { WORK_INTELLIGENCE_DB = ${JSON.stringify(database)} }`);
    const text = `model = "m"\n\n${block}`;
    writeFileSync(fixture.paths.codexConfig, text);
    const manifest = readJson(fixture.paths.manifest) as { components: Array<Record<string, unknown>> };
    const entry = manifest.components.find((item) => item.id === "codexMcp")!;
    Object.assign(entry, { kind: "toml-block", expected: block, adopted: true });
    writeJson(fixture.paths.manifest, manifest);
    return text;
  }

  const dropped =
    "移除 Codex config.toml 的 mcp_servers.work-intelligence.env.WORK_INTELLIGENCE_DB：值就是 App 目前的資料庫，之後跟隨 App 的資料庫。";
  const droppedRecorded =
    "移除 Codex config.toml 的 mcp_servers.work-intelligence.env.WORK_INTELLIGENCE_DB：安裝紀錄顯示這個值是 App 先前寫入的，之後跟隨 App 目前的資料庫。";

  it.each([
    ["as the old App left it", (text: string) => text],
    [
      "after Codex dropped END and appended a table (acceptance 1)",
      (text: string) => `${text.replace(`${END}\n`, "")}${MARKET}`,
    ],
  ])("removes only that variable from an old adoption %s", (_name, edit) => {
    const { fixture, database, options } = appFixture();
    const shim = options.target?.kind === "launcher" ? options.target.shimPath : SHIM;
    expect(
      applyAgentSetupTransaction(createAgentSetupPlan(options), { journalPath: fixture.paths.journal }).outcome,
    ).toBe("committed");
    const text = edit(seedOldAdoption(fixture, shim, database));
    writeFileSync(fixture.paths.codexConfig, text);
    writeFileSync(fixture.paths.skillSource, "# Work Intelligence\n\nFixture skill v2.\n");

    const plan = createAgentSetupPlan(options);

    expect(allConflicts(plan)).toEqual([]);
    expect(plan.actions).toContain(droppedRecorded);
    expect(applyAgentSetupTransaction(plan, { journalPath: fixture.paths.journal }).outcome).toBe("committed");
    const withoutVariable = text
      .replace(`env = { WORK_INTELLIGENCE_DB = ${JSON.stringify(database)} }\n`, "")
      .replace(`${START}\n`, "")
      .replace(`${END}\n`, "");
    expect(config(fixture)).toBe(withoutVariable);
    expect(readFileSync(fixture.paths.codexSkill, "utf8")).toContain("Fixture skill v2.");
    expect(codexRecord(fixture)).toEqual({
      id: "codexMcp",
      kind: "toml-keys",
      expected: { command: shim, args: ["mcp"] },
      adopted: true,
    });
    expect(createAgentSetupPlan(options).mutations).toEqual([]);
    expect(
      undoAgentSetupOperation(fixture.paths.journal, { homeDirectory: fixture.options.homeDirectory }).status,
    ).toBe("undone");
    expect(config(fixture)).toBe(text);
  });

  /**
   * Round-4 red team M1: the old adoption wrote the App's database of that day. After the App moved to another file
   * (local copy, "use this database"), or the old file is gone, or the desktop has no database setting, the record
   * still proves the App wrote that value, so it is taken out instead of blocking every component.
   */
  it.each([
    ["the App switched to another database", "switch"],
    ["the old database file was deleted", "delete"],
    ["the App has no database setting", "none"],
  ] as const)("removes an old adoption's variable when %s", (_name, change) => {
    const { fixture, database, options } = appFixture();
    const shim = options.target?.kind === "launcher" ? options.target.shimPath : SHIM;
    expect(
      applyAgentSetupTransaction(createAgentSetupPlan(options), { journalPath: fixture.paths.journal }).outcome,
    ).toBe("committed");
    const text = `${seedOldAdoption(fixture, shim, database).replace(`${END}\n`, "")}${MARKET}`;
    writeFileSync(fixture.paths.codexConfig, text);
    writeFileSync(fixture.paths.skillSource, "# Work Intelligence\n\nFixture skill v2.\n");
    const moved = join(fixture.options.repositoryRoot, "local", "work-intelligence.sqlite");
    mkdirSync(join(fixture.options.repositoryRoot, "local"), { recursive: true });
    writeFileSync(moved, "");
    if (change === "delete") rmSync(database);
    const later: AgentSetupPlanOptions =
      change === "none"
        ? { ...options, appDatabasePath: undefined }
        : { ...options, appDatabasePath: change === "switch" ? moved : database };

    const plan = createAgentSetupPlan(later);

    expect(allConflicts(plan)).toEqual([]);
    expect(plan.actions).toContain(droppedRecorded);
    expect(applyAgentSetupTransaction(plan, { journalPath: fixture.paths.journal }).outcome).toBe("committed");
    expect(config(fixture)).toBe(
      text.replace(`env = { WORK_INTELLIGENCE_DB = ${JSON.stringify(database)} }\n`, "").replace(`${START}\n`, ""),
    );
    expect(readFileSync(fixture.paths.codexSkill, "utf8")).toContain("Fixture skill v2.");
    expect(codexRecord(fixture)).toEqual({
      id: "codexMcp",
      kind: "toml-keys",
      expected: { command: shim, args: ["mcp"] },
      adopted: true,
    });
    expect(createAgentSetupPlan(later).mutations).toEqual([]);
    expect(
      undoAgentSetupOperation(fixture.paths.journal, { homeDirectory: fixture.options.homeDirectory }).status,
    ).toBe("undone");
    expect(config(fixture)).toBe(text);
  });

  it("still refuses a variable that differs from what the record says the App wrote", () => {
    const { database } = appFixture();
    const elsewhere = `${database}.other`;
    writeFileSync(elsewhere, "");
    const text = `${block(SHIM)}env = { WORK_INTELLIGENCE_DB = ${JSON.stringify(elsewhere)} }\n`;
    const recorded = { ...D, env: { WORK_INTELLIGENCE_DB: `${database}.old` } };

    const step = planCodexMcpInstall(text, recorded, D, other, "/synthetic/checkout", {}, "zh-TW");

    expect(step.kind === "conflict" && step.message).toContain("env.WORK_INTELLIGENCE_DB 讓 MCP 不使用 App 的資料庫");
  });

  it("matches the App's database written with a trailing separator (round-4 red team L4)", () => {
    const { database } = appFixture();
    const head = `[mcp_servers.work-intelligence]\ncommand = ${JSON.stringify(SHIM)}\nargs = ["mcp"]\n`;
    const step = planCodexMcpInstall(
      `${head}env = { WORK_INTELLIGENCE_DB = ${JSON.stringify(`${database}/`)} }\n`,
      D,
      D,
      other,
      "/synthetic/checkout",
      { appDatabase: `${database}/` },
      "zh-TW",
    );

    expect(step).toEqual({ kind: "write", next: head, owned: true, actions: [dropped] });
  });

  it.each([
    [
      "an env table holding only it",
      (db: string) => `[mcp_servers.work-intelligence.env]\nWORK_INTELLIGENCE_DB = ${JSON.stringify(db)}\n`,
      "",
    ],
    [
      "an inline env with another variable",
      (db: string) => `env = { FOO = "bar", WORK_INTELLIGENCE_DB = ${JSON.stringify(db)} }\n`,
      'env = { FOO = "bar" }\n',
    ],
    ["a dotted key", (db: string) => `env.WORK_INTELLIGENCE_DB = ${JSON.stringify(db)}\n`, ""],
  ])("takes only the variable out of %s and keeps everything else", (_name, env, rest) => {
    const { database } = appFixture();
    const head = `model = "m"\n[mcp_servers.work-intelligence]\ncommand = ${JSON.stringify(SHIM)}\nargs = ["mcp"]\n`;
    const step = planCodexMcpInstall(
      `${head}${env(database)}${MARKET}`,
      D,
      D,
      other,
      "/synthetic/checkout",
      {
        appDatabase: database,
      },
      "zh-TW",
    );

    expect(step).toEqual({ kind: "write", next: `${head}${rest}${MARKET}`, owned: true, actions: [dropped] });
  });

  it.each([
    [
      "another database file",
      (other: string) => `WORK_INTELLIGENCE_DB = ${JSON.stringify(other)}`,
      "env.WORK_INTELLIGENCE_DB",
    ],
    ["a relative path", () => 'WORK_INTELLIGENCE_DB = "data/work-intelligence.sqlite"', "env.WORK_INTELLIGENCE_DB"],
    [
      "the App's database next to WORK_INTELLIGENCE_HOME",
      (_other: string, database: string) =>
        `WORK_INTELLIGENCE_DB = ${JSON.stringify(database)}, WORK_INTELLIGENCE_HOME = "/synthetic/home"`,
      "env.WORK_INTELLIGENCE_HOME 讓",
    ],
  ])("still refuses %s", (_name, env, named) => {
    const { database } = appFixture();
    const elsewhere = `${database}.other`;
    writeFileSync(elsewhere, "");
    const text = `${block(SHIM)}env = { ${env(elsewhere, database)} }\n`;
    const step = planCodexMcpInstall(text, D, D, other, "/synthetic/checkout", { appDatabase: database }, "zh-TW");

    expect(step.kind === "conflict" && step.message).toContain(named);
    expect(step.kind === "conflict" && step.message).not.toContain("env.WORK_INTELLIGENCE_DB、");
  });

  it("does not adopt a checkout registration whose env selects a database through WORK_INTELLIGENCE_HOME (round-3 red team L1)", () => {
    const { fixture, options } = appFixture();
    const text = `model = "m"\n[mcp_servers.work-intelligence]\ncommand = "node"\nargs = [${JSON.stringify(join(fixture.options.repositoryRoot, "apps", "mcp", "dist", "index.js"))}]\nenv = { WORK_INTELLIGENCE_HOME = "/synthetic/other-home" }\n`;
    writeFileSync(fixture.paths.codexConfig, text);

    const plan = createAgentSetupPlan({ ...options, adopt: { repositoryRoots: [fixture.options.repositoryRoot] } });

    expect(plan.adopted ?? []).toEqual([]);
    expect(unitConflicts(plan).join("\n")).toContain("（env 設定了 WORK_INTELLIGENCE_HOME，資料庫位置不由 App 決定）");
    expect(plan.mutations.some((mutation) => mutation.path === fixture.paths.codexConfig)).toBe(false);
  });

  it("does not adopt a Claude registration whose env selects a database through WORK_INTELLIGENCE_CONFIG_DIR (round-3 red team L1)", () => {
    const { fixture, options } = appFixture();
    const entry = {
      command: "node",
      args: [join(fixture.options.repositoryRoot, "apps", "mcp", "dist", "index.js")],
      env: { WORK_INTELLIGENCE_CONFIG_DIR: "/synthetic/config" },
    };
    writeJson(fixture.paths.claudeJson, { mcpServers: { "work-intelligence": entry } });

    const plan = createAgentSetupPlan({ ...options, adopt: { repositoryRoots: [fixture.options.repositoryRoot] } });

    expect(plan.adopted ?? []).toEqual([]);
    expect(unitConflicts(plan).join("\n")).toContain(
      "（env 設定了 WORK_INTELLIGENCE_CONFIG_DIR，資料庫位置不由 App 決定）",
    );
    expect(plan.mutations.some((mutation) => mutation.path === fixture.paths.claudeJson)).toBe(false);
  });
});

describe("Codex MCP record migration (acceptance 8)", () => {
  const readRecord = (bytes: Buffer): ReturnType<typeof parseManifest> => parseManifest(bytes, "/home/synthetic");
  const manifest = (components: unknown[]): Buffer => Buffer.from(JSON.stringify({ version: 2, components }));

  it("reads an old block record as its command and args and keeps the adopted flag", () => {
    const parsed = readRecord(manifest([{ id: "codexMcp", kind: "toml-block", expected: block(SHIM), adopted: true }]));
    expect(parsed.conflict).toBeUndefined();
    expect(parsed.manifest.components).toEqual([{ id: "codexMcp", kind: "toml-keys", expected: D, adopted: true }]);
  });

  it("keeps the WORK_INTELLIGENCE_DB an old adoption wrote in its block as the App's value (round-4 red team M1)", () => {
    const old = `${START}\n[mcp_servers.work-intelligence]\ncommand = ${JSON.stringify(SHIM)}\nargs = ["mcp"]\nenv = { FOO = "bar", WORK_INTELLIGENCE_DB = "/synthetic/data/app.sqlite" }\n${END}\n`;
    const parsed = readRecord(manifest([{ id: "codexMcp", kind: "toml-block", expected: old, adopted: true }]));
    const entry = {
      id: "codexMcp",
      kind: "toml-keys",
      expected: { ...D, env: { WORK_INTELLIGENCE_DB: "/synthetic/data/app.sqlite" } },
      adopted: true,
    };

    expect(parsed.conflict).toBeUndefined();
    expect(parsed.manifest.components).toEqual([entry]);
    expect(readRecord(manifest([entry])).manifest.components).toEqual([entry]);
  });

  it.each([
    ["another variable", { WORK_INTELLIGENCE_DB: "/synthetic/a.sqlite", FOO: "bar" }],
    ["a non-string path", { WORK_INTELLIGENCE_DB: 1 }],
    ["no database", {}],
  ])("refuses a new record whose env holds %s", (_name, env) => {
    const parsed = readRecord(manifest([{ id: "codexMcp", kind: "toml-keys", expected: { ...D, env } }]));
    expect(parsed.conflict?.("zh-TW")).toContain("未知項目");
  });

  it("refuses an old block that no longer parses instead of dropping the ownership it held", () => {
    const parsed = readRecord(manifest([{ id: "codexMcp", kind: "toml-block", expected: "[mcp_servers\n" }]));
    expect(parsed.conflict?.("zh-TW")).toBe("Work Intelligence 安裝紀錄的 Codex MCP 項目無法讀取；保留且拒絕修改。");
    expect(parsed.manifest.components).toEqual([]);
  });

  it("refuses a new record whose values are not a command and string args", () => {
    const parsed = readRecord(
      manifest([{ id: "codexMcp", kind: "toml-keys", expected: { command: SHIM, args: [1] } }]),
    );
    expect(parsed.conflict?.("zh-TW")).toContain("未知項目");
  });
});
