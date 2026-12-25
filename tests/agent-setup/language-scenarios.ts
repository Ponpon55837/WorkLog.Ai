import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  applyAgentSetupPlan,
  createAgentSetupPlan,
  describeAgentSetupMutations,
  findCheckoutRegistrations,
  agentSkillFindingText,
  inspectAgentSkillCopies,
  type AgentSetupPlan,
  type AgentSetupPlanOptions,
} from "@work-intelligence/agent-setup";
import {
  planCodexMcpInstall,
  planCodexMcpRemoval,
  codexDesiredValues,
} from "../../packages/agent-setup/src/codex-mcp.js";
import { checkoutHookScriptConflict } from "../../packages/agent-setup/src/plan.js";
import type { DisplayLanguage } from "../../plugins/work-intelligence/scripts/display-language.mjs";
import { createFixture, readJson, writeJson, type SetupFixture } from "./fixture.js";

const SHIM = "/opt/Work Intelligence/bin/work-intelligence-launcher";
const SERVER = "[mcp_servers.work-intelligence]\n";
const extraRoots: string[] = [];

export function removeScenarioRoots(): void {
  for (const root of extraRoots.splice(0)) rmSync(root, { recursive: true, force: true });
}

/** Every message the package can produce, as one transcript of the given language. */
export function transcript(language: DisplayLanguage): string {
  const lines: string[] = [];
  const temporaryRoots: string[] = [];

  const base = (): { fixture: SetupFixture; options: AgentSetupPlanOptions } => {
    const fixture = createFixture();
    temporaryRoots.push(fixture.temporaryRoot);
    return { fixture, options: { ...fixture.options, language } };
  };
  const launcher = (fixture: SetupFixture, extra: Partial<AgentSetupPlanOptions> = {}): AgentSetupPlanOptions => ({
    ...fixture.options,
    language,
    target: { kind: "launcher", shimPath: SHIM, skillSourcePath: fixture.paths.skillSource },
    ...extra,
  });
  const record = (title: string, values: readonly string[]): void => {
    lines.push(`# ${title}`, ...values);
  };
  const planLines = (title: string, plan: AgentSetupPlan): AgentSetupPlan => {
    record(title, [
      ...plan.actions.map((line) => `action ${line}`),
      ...[...plan.conflicts, ...plan.units.flatMap((unit) => unit.conflicts)].map((line) => `conflict ${line}`),
      ...plan.mutations.map((mutation) => `mutation ${mutation.label}`),
    ]);
    return plan;
  };
  const install = (title: string, options: AgentSetupPlanOptions): AgentSetupPlan =>
    planLines(title, createAgentSetupPlan(options, "install"));
  const uninstall = (title: string, options: AgentSetupPlanOptions): AgentSetupPlan =>
    planLines(title, createAgentSetupPlan(options, "uninstall"));
  const commit = (options: AgentSetupPlanOptions): void => {
    applyAgentSetupPlan(createAgentSetupPlan(options));
  };

  {
    const { fixture, options } = base();
    install("fresh install", options);
    commit(options);
    install("no change", options);
    writeFileSync(fixture.paths.skillSource, "# Work Intelligence\n\nSkill v2.\n");
    install("update", options);
    uninstall("uninstall", options);
  }
  {
    const { fixture, options } = base();
    rmSync(join(options.repositoryRoot, "apps", "mcp", "dist", "launcher.js"));
    install("missing build", options);
    rmSync(fixture.paths.skillSource);
    install("missing skill", options);
    install("adopt without launcher", { ...options, adopt: { repositoryRoots: [] } });
    uninstall("uninstall without record", options);
    uninstall("uninstall adopt without launcher", { ...options, adopt: { repositoryRoots: [] } });
  }
  for (const [title, platform, shimPath] of [
    ["relative shim", "linux", "bin/work-intelligence-launcher"],
    ["shim without drive", "win32", "\\\\server\\work-intelligence-launcher.cmd"],
    ["unsafe shim", "linux", "/opt/$x/work-intelligence-launcher"],
    ["shim name", "linux", "/opt/other-launcher"],
  ] as const) {
    const { fixture, options } = base();
    install(title, {
      ...options,
      platform,
      target: { kind: "launcher", shimPath, skillSourcePath: fixture.paths.skillSource },
    });
  }
  record("hook scripts", [
    String(checkoutHookScriptConflict("\\\\server\\a.js", "win32", language)),
    String(checkoutHookScriptConflict("C:\\$x\\a.js", "win32", language)),
  ]);
  {
    const { fixture, options } = base();
    writeJson(fixture.paths.claudeSettings, { enabledPlugins: { "work-intelligence@fixture": true } });
    writeFileSync(fixture.paths.codexConfig, '[plugins."work-intelligence@fixture"]\nenabled = true\n');
    install("plugins", options);
  }
  for (const [title, config] of [
    ["codex hooks disabled", "[features]\nhooks = false\n"],
    ["codex hooks unknown", "features = 1\n"],
    ["unparseable", "model = \n"],
    ["server not a table", '[mcp_servers]\nwork-intelligence = "x"\n'],
    ["url transport", `${SERVER}url = "http://127.0.0.1:9"\n`],
    ["hand written", `${SERVER}args = ["x"]\n`],
    ["hand written direct", `${SERVER}command = "node"\nargs = ["<ROOT>/apps/mcp/dist/index.js"]\n`],
    ["hand written launcher", `${SERVER}command = "node"\nargs = ["<ROOT>/apps/mcp/dist/launcher.js"]\n`],
  ] as const) {
    const { fixture, options } = base();
    writeFileSync(fixture.paths.codexConfig, config.replace("<ROOT>", options.repositoryRoot.replaceAll("\\", "/")));
    install(title, options);
  }
  {
    const { fixture, options } = base();
    const desired = codexDesiredValues(options);
    const other = (): "other" => "other";
    const direct = (): "direct" => "direct";
    const app = join(fixture.temporaryRoot, "app.sqlite");
    writeFileSync(app, "");
    const current = `${SERVER}command = "${SHIM}"\nargs = ["mcp"]\n`;
    const values = { command: SHIM, args: ["mcp"] };
    const step = (title: string, result: ReturnType<typeof planCodexMcpInstall>): void =>
      record(title, result.kind === "conflict" ? [result.message] : result.actions);
    const removal = (title: string, result: ReturnType<typeof planCodexMcpRemoval>): void =>
      record(title, result.kind === "keep" ? [result.message] : [result.kind]);
    const run = (title: string, text: string, recorded = values, follows: { appDatabase?: string } | undefined = {}) =>
      step(title, planCodexMcpInstall(text, recorded, values, other, "/synthetic/checkout", follows, language));
    run("changed keys", `${SERVER}command = "x"\nargs = ["y"]\n`);
    run("unsafe write", `mcp_servers = { work-intelligence = { command = "/old", args = ["mcp"] } }\n`, {
      command: "/old",
      args: ["mcp"],
    });
    run("other database", `${current}env = { WORK_INTELLIGENCE_HOME = "/x" }\n`);
    run("dropped recorded", `${current}env = { WORK_INTELLIGENCE_DB = "/old.sqlite" }\n`, {
      ...values,
      ...{ env: { WORK_INTELLIGENCE_DB: "/old.sqlite" } },
    });
    run("dropped app", `${current}env = { WORK_INTELLIGENCE_DB = "${app.replaceAll("\\", "/")}" }\n`, values, {
      appDatabase: app.replaceAll("\\", "/"),
    });
    run(
      "unsafe database remove",
      `mcp_servers = { work-intelligence = { command = "${SHIM}", args = ["mcp"], env = { WORK_INTELLIGENCE_DB = "/old.sqlite" } } }\n`,
      { ...values, ...{ env: { WORK_INTELLIGENCE_DB: "/old.sqlite" } } },
    );
    step(
      "keep direct",
      planCodexMcpInstall(
        `mcp_servers = { work-intelligence = { command = "node", args = ["/synthetic/checkout/apps/mcp/dist/index.js"] } }\n`,
        undefined,
        desired,
        direct,
        "/synthetic/checkout",
        undefined,
        language,
      ),
    );
    removal("remove unparseable", planCodexMcpRemoval("model = \n", values, language));
    removal("remove not a table", planCodexMcpRemoval('[mcp_servers]\nwork-intelligence = "x"\n', values, language));
    removal("remove changed", planCodexMcpRemoval(`${SERVER}command = "x"\n`, values, language));
    removal(
      "remove unsafe",
      planCodexMcpRemoval(`mcp_servers = { work-intelligence = { command = "${SHIM}" } }\n`, values, language),
    );
  }
  for (const [title, claudeJson, settings] of [
    ["not an object", "[]", "{}"],
    ["unsupported property", '{"mcpServers":1}', '{"hooks":1}'],
    ["different entry", '{"mcpServers":{"work-intelligence":{"command":"x"}}}', '{"hooks":{"Stop":1}}'],
    [
      "similar hook",
      "{}",
      '{"hooks":{"Stop":[{"matcher":"x","hooks":[{"type":"command","command":"node <SCRIPT>"}]}]}}',
    ],
    ["same hook", "{}", '{"hooks":{"Stop":[{"hooks":[{"type":"command","command":"node <SCRIPT>","extra":1}]}]}}'],
  ] as const) {
    const { fixture, options } = base();
    const script = join(options.repositoryRoot, "apps", "mcp", "dist", "finalize-reminder.js");
    writeFileSync(fixture.paths.claudeJson, claudeJson);
    writeJson(
      fixture.paths.claudeSettings,
      JSON.parse(settings.replaceAll("<SCRIPT>", JSON.stringify(`'${script.replaceAll("'", "'\\''")}'`).slice(1, -1))),
    );
    install(title, options);
  }
  {
    const { fixture, options } = base();
    writeJson(fixture.paths.claudeJson, {
      mcpServers: {
        "work-intelligence": {
          type: "stdio",
          command: "node",
          args: [join(options.repositoryRoot, "apps", "mcp", "dist", "index.js")],
        },
      },
    });
    writeJson(fixture.paths.codexHooks, {
      hooks: {
        PostToolUse: [
          {
            matcher: "^(apply_patch|.*work_finalize_session)$",
            hooks: [
              {
                type: "command",
                command: `node '${join(options.repositoryRoot, "apps", "mcp", "dist", "codex-finalize-reminder.js").replaceAll("'", "'\\''")}'`,
              },
            ],
          },
        ],
      },
    });
    install("upgrades", options);
  }
  {
    const { fixture, options } = base();
    commit(options);
    const claudeJson = readJson(fixture.paths.claudeJson) as { mcpServers: Record<string, unknown> };
    claudeJson.mcpServers["work-intelligence"] = { type: "stdio", command: "node", args: ["changed.js"] };
    writeJson(fixture.paths.claudeJson, claudeJson);
    const settings = readJson(fixture.paths.claudeSettings) as { hooks: Record<string, unknown> };
    settings.hooks.Stop = 1;
    settings.hooks.PreCompact = [{ hooks: [{ type: "command", command: "changed", extra: 1 }] }];
    const preToolUse = settings.hooks.PreToolUse as { hooks: { command: string }[] }[];
    preToolUse[0]!.hooks[0]!.command += " --changed";
    writeJson(fixture.paths.claudeSettings, settings);
    writeFileSync(fixture.paths.codexSkill, "edited\n");
    install("changed after install", options);
    uninstall("uninstall changed", options);
    install("changed directories", { ...options, codexHomeDirectory: join(fixture.temporaryRoot, "elsewhere") });
  }
  {
    const { fixture, options } = base();
    commit(options);
    writeJson(fixture.paths.claudeJson, {});
    writeJson(fixture.paths.claudeSettings, {});
    writeJson(fixture.paths.codexHooks, {});
    writeFileSync(fixture.paths.codexConfig, "");
    rmSync(fixture.paths.codexSkill);
    uninstall("uninstall after removal by hand", options);
    const manifest = readJson(fixture.paths.manifest);
    writeJson(fixture.paths.manifest, { ...manifest, components: [] });
    uninstall("nothing removable", options);
    writeJson(fixture.paths.manifest, {
      ...manifest,
      components: [{ id: "unknownHook", kind: "json-array-item", expected: {} }],
    });
    uninstall("unknown entry", options);
  }
  for (const [title, manifest] of [
    ["manifest format", '{"version":9}'],
    ["manifest item", '{"version":2,"components":[1]}'],
    ["manifest legacy item", '{"version":1,"components":[{"id":"codexLegacySkill","kind":"file","expected":""}]}'],
    ["manifest kind", '{"version":2,"components":[{"id":"x","kind":"y"}]}'],
    ["manifest codex", '{"version":2,"components":[{"id":"codexMcp","kind":"toml-block","expected":"x"}]}'],
    [
      "manifest duplicate",
      '{"version":2,"components":[{"id":"claudeSkill","kind":"file","expected":""},{"id":"claudeSkill","kind":"file","expected":""}]}',
    ],
    ["manifest json", "{"],
  ] as const) {
    const { fixture, options } = base();
    writeFileSync(fixture.paths.manifest, manifest);
    install(title, options);
  }
  {
    const { fixture, options } = base();
    mkdirSync(fixture.paths.claudeSettings, { recursive: true });
    writeFileSync(join(options.homeDirectory, ".agents"), "");
    install("unreadable files", options);
    record(
      "skills unreadable",
      inspectAgentSkillCopies(options.homeDirectory, options.repositoryRoot).map((item) =>
        agentSkillFindingText(item.reason, language),
      ),
    );
  }
  {
    const { fixture, options } = base();
    const skills = (title: string): void =>
      record(
        title,
        inspectAgentSkillCopies(options.homeDirectory, options.repositoryRoot).map((item) =>
          agentSkillFindingText(item.reason, language),
        ),
      );
    skills("skills missing");
    commit(options);
    const legacy = join(options.homeDirectory, ".codex", "skills", "work-intelligence");
    mkdirSync(legacy, { recursive: true });
    writeFileSync(join(legacy, "SKILL.md"), "# Work Intelligence\n\nFixture skill.\n");
    skills("skills current");
    writeFileSync(fixture.paths.skillSource, "changed\n");
    const source = join(options.repositoryRoot, ".agents", "skills", "work-intelligence", "SKILL.md");
    writeFileSync(source, "changed\n");
    skills("skills stale");
    rmSync(source);
    skills("skills without source");
  }
  {
    const { options } = base();
    const plan = createAgentSetupPlan(options);
    mkdirSync(dirname(plan.mutations[0]!.path), { recursive: true });
    writeFileSync(plan.mutations[0]!.path, "raced\n");
    record("apply after change", applyAgentSetupPlan(plan).conflicts);
  }
  {
    const { fixture, options } = base();
    const plan = createAgentSetupPlan(options);
    const backup = plan.mutations.find((mutation) => mutation.backupPath)!;
    writeFileSync(backup.backupPath!, "x");
    record("apply with backup", applyAgentSetupPlan(plan).conflicts);
    rmSync(backup.backupPath!);
    rmSync(fixture.paths.claudeJson);
    mkdirSync(fixture.paths.claudeJson);
    record("apply unreadable", [String(applyAgentSetupPlan(plan).error)]);
  }
  {
    const { options } = base();
    const plan = createAgentSetupPlan(options);
    const raced = applyAgentSetupPlan(plan, {
      beforeWrite: (mutation, index) => {
        if (index !== 1) return;
        mkdirSync(dirname(mutation.path), { recursive: true });
        writeFileSync(mutation.path, "raced\n");
      },
    });
    record("apply raced", raced.conflicts);
  }
  {
    const { options } = base();
    const plan = createAgentSetupPlan(options);
    const failed = applyAgentSetupPlan(plan, {
      beforeWrite: (_mutation, index) => {
        if (index !== 1) return;
        // The restore of the first item fails too, so the joined message is produced.
        rmSync(plan.mutations[0]!.path, { force: true });
        mkdirSync(join(plan.mutations[0]!.path, "x"), { recursive: true });
        throw new Error("boom");
      },
    });
    record("apply failed", [String(failed.error)]);
  }
  {
    const { options } = base();
    const big = Buffer.alloc(2 * 1024 * 1024 + 1, "x");
    const plan = createAgentSetupPlan(options);
    const [first] = plan.mutations;
    record(
      "too large",
      describeAgentSetupMutations({ ...plan, mutations: [{ ...first!, after: big }] })[0]!.hunks[0]!.lines.map(
        (line) => line.text,
      ),
    );
  }

  adoption(language, base, launcher, install, record);

  return normalize(lines.join("\n"), temporaryRoots);
}

function adoption(
  language: DisplayLanguage,
  base: () => { fixture: SetupFixture; options: AgentSetupPlanOptions },
  launcher: (fixture: SetupFixture, extra?: Partial<AgentSetupPlanOptions>) => AgentSetupPlanOptions,
  install: (title: string, options: AgentSetupPlanOptions) => AgentSetupPlan,
  record: (title: string, values: readonly string[]) => void,
): void {
  const dist = (root: string, name: string): string => [root, "apps", "mcp", "dist", name].join("/");
  const hook = (command: string) => ({ hooks: [{ type: "command", command }] });
  const shape = (title: string, mcp: unknown, hooks: Record<string, unknown>, roots: "own" | "none" = "own"): void => {
    const { fixture } = base();
    const root = fixture.options.repositoryRoot;
    const text = JSON.stringify({ mcp, hooks }).replaceAll("<ROOT>", JSON.stringify(root).slice(1, -1));
    const parsed = JSON.parse(text) as { mcp?: unknown; hooks: Record<string, unknown> };
    if (parsed.mcp) writeJson(fixture.paths.claudeJson, { mcpServers: { "work-intelligence": parsed.mcp } });
    writeJson(fixture.paths.claudeSettings, { hooks: parsed.hooks });
    const options = launcher(fixture, { adopt: { repositoryRoots: roots === "own" ? [root] : [] } });
    install(`adopt ${title}`, options);
    record(
      `found ${title}`,
      findCheckoutRegistrations(options).map((item) => String(item.reason)),
    );
  };
  const launcherJs = dist("<ROOT>", "launcher.js");
  const reminder = `node "${dist("<ROOT>", "finalize-reminder.js")}"`;
  shape("recognised", { command: "node", args: [launcherJs] }, { Stop: [hook(reminder)] });
  shape("outside list", { command: "node", args: [launcherJs] }, {}, "none");
  shape("no command", { type: "http" }, {});
  shape("other program", { command: "python", args: [launcherJs] }, {});
  shape("two args", { command: "node", args: [launcherJs, "x"] }, {});
  shape("relative script", { command: "node", args: ["apps/mcp/dist/launcher.js"] }, {});
  shape("relative root", { command: "node", args: ["x/apps/mcp/dist/launcher.js"] }, {});
  shape("other script", { command: "node", args: ["/x/y.js"] }, {});
  shape("env shape", { command: "node", args: [launcherJs], env: 1 }, {});
  shape("env home", { command: "node", args: [launcherJs], env: { WORK_INTELLIGENCE_HOME: "x" } }, {});
  shape("memory database", { command: "node", args: [launcherJs], env: { WORK_INTELLIGENCE_DB: ":memory:" } }, {});
  shape("relative database", { command: "node", args: [launcherJs], env: { WORK_INTELLIGENCE_DB: "d.sqlite" } }, {});
  shape("pnpm value", { command: "pnpm", args: [1] }, {});
  shape("pnpm directory", { command: "pnpm", args: ["--dir"] }, {});
  shape("pnpm form", { command: "pnpm", args: ["--filter", "x"] }, {});
  shape("pnpm no script", { command: "pnpm", args: ["--dir", "<ROOT>"] }, {});
  shape("pnpm cwd", { command: "pnpm", args: ["start:mcp"], cwd: 1 }, {});
  shape("pnpm relative", { command: "pnpm", args: ["start:mcp"], cwd: "x" }, {});
  shape("hook relative pnpm", null, { Stop: [hook("pnpm exec node finalize-reminder.js")] });
  shape("hook not node", null, { Stop: [hook("sh finalize-reminder.sh")] });
  shape("hook flags", null, { Stop: [hook(`node -r x ${dist("<ROOT>", "finalize-reminder.js")}`)] });
  shape("hook unparsable", null, { Stop: [hook('node "finalize-reminder')] });
  shape("hook event", null, { Notification: [hook(reminder)] });
  shape("hook twice", null, { Stop: [hook(reminder), hook(`${reminder} `)] });
  shape("duplicate of launcher", null, { Stop: [hook(`'${SHIM}' claude-finalize-reminder`), hook(reminder)] });

  const toml = (
    title: string,
    body: string,
    extra: (fixture: SetupFixture) => Partial<AgentSetupPlanOptions> = () => ({}),
  ): void => {
    const { fixture } = base();
    const root = fixture.options.repositoryRoot;
    writeFileSync(fixture.paths.codexConfig, body.replaceAll("<ROOT>", root.replaceAll("\\", "/")));
    const options = launcher(fixture, { adopt: { repositoryRoots: [root] }, ...extra(fixture) });
    install(`adopt ${title}`, options);
    record(
      `found ${title}`,
      findCheckoutRegistrations(options).map((item) => String(item.reason)),
    );
  };
  const table = '[mcp_servers.work-intelligence]\ncommand = "node"\nargs = ["<ROOT>/apps/mcp/dist/launcher.js"]\n';
  const app = (fixture: SetupFixture): Partial<AgentSetupPlanOptions> => {
    const path = join(fixture.options.repositoryRoot, "data", "work-intelligence.sqlite");
    mkdirSync(join(fixture.options.repositoryRoot, "data"), { recursive: true });
    writeFileSync(path, "");
    return { appDatabasePath: path };
  };
  const elsewhere = (fixture: SetupFixture): Partial<AgentSetupPlanOptions> => ({
    appDatabasePath: join(fixture.temporaryRoot, "other.sqlite"),
  });
  toml("toml plain", table);
  toml("toml app missing", table, app);
  toml("toml app recorded", `${table}env = { WORK_INTELLIGENCE_DB = "<ROOT>/data/work-intelligence.sqlite" }\n`, app);
  toml("toml relative", `${table}env = { WORK_INTELLIGENCE_DB = "d.sqlite" }\n`);
  toml("toml other database", table, elsewhere);
  toml(
    "toml inline",
    'mcp_servers = { work-intelligence = { command = "node", args = ["<ROOT>/apps/mcp/dist/launcher.js"] } }\n',
  );
  toml(
    "toml multiline args",
    '[mcp_servers.work-intelligence]\ncommand = """node"""\nargs = ["<ROOT>/apps/mcp/dist/launcher.js"]\n',
  );
  toml(
    "toml cwd",
    'mcp_servers.work-intelligence.cwd = "<ROOT>"\n[mcp_servers.work-intelligence]\ncommand = "pnpm"\nargs = ["start:mcp"]\n',
  );
  toml("toml database form", `${table}env = { WORK_INTELLIGENCE_DB = """d.sqlite""" }\n`);
  toml("toml env form", `${table}env.OTHER = "x"\n`);

  const { fixture } = base();
  const root = fixture.options.repositoryRoot;
  const elsewhereRoot = mkdtempSync(join(tmpdir(), "work-intelligence-agent-setup-package-"));
  extraRoots.push(elsewhereRoot);
  writeJson(fixture.paths.claudeJson, {
    mcpServers: { "work-intelligence": { command: "node", args: [dist(root, "launcher.js")] } },
  });
  writeJson(fixture.paths.claudeSettings, {
    hooks: { Stop: [hook(`node "${dist(elsewhereRoot, "finalize-reminder.js")}"`)] },
  });
  install("adopt mixed databases", {
    ...launcher(fixture, { adopt: { repositoryRoots: [root, elsewhereRoot] }, ...app(fixture) }),
    language,
  });
}

// Temp roots and backup stamps differ per run; on Windows the separators after them do too.
function normalize(text: string, temporaryRoots: readonly string[]): string {
  let result = text;
  for (const root of [...temporaryRoots, ...extraRoots]) {
    for (const form of [JSON.stringify(root).slice(1, -1), root, root.replaceAll("\\", "/")]) {
      result = result.replaceAll(form, "<TMP>");
    }
  }
  return result.replaceAll(/(backup-\d{8}T\d{9}Z)-[0-9a-f]{8}/g, "$1-<HASH>");
}
