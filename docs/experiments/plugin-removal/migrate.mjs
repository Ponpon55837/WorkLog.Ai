#!/usr/bin/env node
/**
 * Plugin -> removed -> App settings, with the real CLIs and the App's real launcher, each case in its own fake home.
 *
 *   node docs/experiments/plugin-removal/migrate.mjs --claude <claude> --codex <codex> --plugin-checkout <dir>
 *     --runtime-root <dir> --scratch <dir>
 *
 * --plugin-checkout: a `git archive` of a version that still has the plugin (it is copied, never changed).
 * --runtime-root: `node scripts/desktop-runtime-spike/build.mjs --runtime node --out <dir>` of the version to upgrade to.
 * Needs `pnpm build`. Prints one JSON object per step; exits 1 when an expectation fails.
 */
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";
import { parseArgs } from "node:util";
import {
  applyAgentSetupPlan,
  createAgentSetupPlan,
  inspectAgentRegistrations,
  readCodexPluginHooksPresent,
} from "../../../packages/agent-setup/dist/index.js";
import { classifyAgentStatus } from "../../../packages/desktop-core/dist/agents/status.js";
import { publishIntegrationRecord } from "../../../packages/desktop-core/dist/integration/record.js";
import { claudeSees, codexSees, homeEnvironment, newHome, run } from "./hosts.mjs";

const { values } = parseArgs({
  options: Object.fromEntries(
    ["claude", "codex", "plugin-checkout", "runtime-root", "scratch"].map((name) => [name, { type: "string" }]),
  ),
});
const claude = resolve(values.claude);
const codex = resolve(values.codex);
const runtimeRoot = resolve(values["runtime-root"]);
const shimPath = join(runtimeRoot, "bin", "work-intelligence-launcher");
const skillSourcePath = resolve(".agents/skills/work-intelligence/SKILL.md");
const scratch = mkdtempSync(join(resolve(values.scratch), "migrate-"));
const PLUGIN = "work-intelligence@worklog-ai";
const none = { servers: 0, tools: 0, stopHooks: 0 };
const one = { servers: 1, tools: 4, stopHooks: 1 };
let failed = 0;

function world(name) {
  const home = newHome(scratch, name);
  const project = join(home, "project");
  const checkout = join(home, "checkout");
  mkdirSync(project);
  cpSync(resolve(values["plugin-checkout"]), checkout, { recursive: true });
  const cli = (command, ...args) => {
    const result = run(command, args, homeEnvironment(home), project);
    if (result.status !== 0) console.log(JSON.stringify({ name, command: args.join(" "), ...result }));
    return result;
  };
  return {
    name,
    home,
    project,
    checkout,
    cli,
    installClaude() {
      cli(claude, "plugin", "marketplace", "add", checkout);
      cli(claude, "plugin", "install", PLUGIN);
    },
    async installCodex() {
      cli(codex, "plugin", "marketplace", "add", checkout);
      cli(codex, "plugin", "add", PLUGIN);
      await codexSees(codex, home, project, { trustHooks: true });
    },
    /** What the App does at start: its launcher is ready and the record names it. */
    async appStarts() {
      await publishIntegrationRecord(join(home, ".work-intelligence", "desktop-integration.json"), {
        runtimeRoot,
        appExecutable: process.execPath,
        appVersion: "0.0.0",
      });
    },
    plan() {
      return createAgentSetupPlan(
        {
          homeDirectory: home,
          repositoryRoot: home,
          language: "en-US",
          target: { kind: "launcher", shimPath, skillSourcePath },
        },
        "install",
      );
    },
    applyApp() {
      const plan = this.plan();
      const applied = applyAgentSetupPlan(plan);
      return {
        actions: plan.actions.map((text) => text.replaceAll(home, "~")),
        written: plan.mutations.length,
        outcome: applied.outcome ?? applied.status ?? "applied",
      };
    },
    /** `pnpm check`, the lines about this Agent only. */
    check(agent) {
      const result = run(
        process.execPath,
        [resolve("apps/server/dist/doctor.js")],
        {
          ...homeEnvironment(home),
          WORK_INTELLIGENCE_LANGUAGE: "en-US",
          WORK_INTELLIGENCE_DB: join(home, "check.sqlite"),
          WORK_INTELLIGENCE_CONFIG_DIR: join(home, ".work-intelligence"),
        },
        resolve("."),
      );
      const lines = result.output.replaceAll(home, "~").split("\n");
      return { status: result.status, lines: lines.filter((line) => line.includes(agent)) };
    },
    /** The facts the App's Agent card is made from (apps/desktop/src/main/agents.ts `cards`). */
    card(agent) {
      const inspection = inspectAgentRegistrations({ homeDirectory: home, repositoryRoot: home });
      const mcp = inspection.registrations.find((entry) => entry.agent === agent && entry.kind === "mcp");
      return {
        state: classifyAgentStatus({
          source: mcp?.source ?? "unknown",
          configWritten: mcp !== undefined,
          configMatches: mcp?.source === "desktop-managed",
          conflict: inspection.duplicates.some((entry) => entry.agent === agent),
          hookTrust: "not-applicable",
          runtime: "compatible",
          selfTest: "not-run",
        }).state,
        sources: inspection.registrations
          .filter((entry) => entry.agent === agent)
          .map((entry) => `${entry.kind}:${entry.source}`),
        ...(agent === "codex" ? { pluginHooksDuplicateNote: readCodexPluginHooksPresent(join(home, ".codex")) } : {}),
      };
    },
  };
}

function report(step, value, expected) {
  const wrong = Object.entries(expected ?? {}).filter(([key, want]) => {
    const got = Array.isArray(value[key]) ? value[key].length : value[key];
    return got !== want;
  });
  if (wrong.length > 0) failed += 1;
  console.log(`${wrong.length > 0 ? "FAIL" : expected ? "ok  " : "info"} ${step} ${JSON.stringify(value)}`);
}

async function claudeCases() {
  const upgraded = world("claude-app-only");
  upgraded.installClaude();
  await upgraded.appStarts();
  report("claude | plugin kept, only the App upgraded", await claudeSees(claude, upgraded.home, upgraded.project), one);
  report("claude | card", upgraded.card("claude-code"));
  report("claude | pnpm check", upgraded.check("Claude"));
  report("claude | preview while the plugin is enabled", { actions: upgraded.plan().actions });

  upgraded.cli(claude, "plugin", "uninstall", PLUGIN);
  upgraded.cli(claude, "plugin", "marketplace", "remove", "worklog-ai");
  report("claude | plugin removed", await claudeSees(claude, upgraded.home, upgraded.project), none);
  report("claude | App settings applied", upgraded.applyApp());
  report("claude | after the switch", await claudeSees(claude, upgraded.home, upgraded.project), one);
  report("claude | card", upgraded.card("claude-code"));

  const both = world("claude-both");
  await both.appStarts();
  both.applyApp();
  both.installClaude();
  report("claude | App settings, then the plugin", await claudeSees(claude, both.home, both.project), {
    servers: 2,
    tools: 8,
    stopHooks: 2,
  });
  report("claude | card", both.card("claude-code"));
  report("claude | pnpm check", both.check("Claude"));
  report("claude | preview", { actions: both.plan().actions, written: both.plan().mutations.length });
  both.cli(claude, "plugin", "disable", PLUGIN);
  report("claude | both, then the plugin disabled", await claudeSees(claude, both.home, both.project), one);
  report("claude | card", both.card("claude-code"));
  report("claude | pnpm check", both.check("Claude"));
  report("claude | preview", { actions: both.plan().actions, written: both.plan().mutations.length });

  const disabled = world("claude-disabled");
  disabled.installClaude();
  disabled.cli(claude, "plugin", "disable", PLUGIN);
  await disabled.appStarts();
  report("claude | plugin disabled, no App settings", await claudeSees(claude, disabled.home, disabled.project), none);
  report("claude | card", disabled.card("claude-code"));
  disabled.applyApp();
  report("claude | then App settings applied", await claudeSees(claude, disabled.home, disabled.project), one);
  disabled.cli(claude, "plugin", "uninstall", PLUGIN);
  disabled.cli(claude, "plugin", "marketplace", "remove", "worklog-ai");
  report("claude | then the plugin uninstalled", await claudeSees(claude, disabled.home, disabled.project), one);

  const pulled = world("claude-pulled");
  pulled.installClaude();
  await pulled.appStarts();
  for (const path of ["plugins", ".claude-plugin", ".agents/plugins"])
    rmSync(join(pulled.checkout, path), { recursive: true });
  report(
    "claude | the marketplace checkout is updated to a version without the plugin",
    await claudeSees(claude, pulled.home, pulled.project),
  );
  report("claude | card", pulled.card("claude-code"));
  report("claude | pnpm check", pulled.check("Claude"));
  report("claude | plugin list", pulled.cli(claude, "plugin", "list"));
  report("claude | uninstall", pulled.cli(claude, "plugin", "uninstall", PLUGIN), { status: 0 });
  report("claude | marketplace remove", pulled.cli(claude, "plugin", "marketplace", "remove", "worklog-ai"), {
    status: 0,
  });
  pulled.applyApp();
  report("claude | after the switch", await claudeSees(claude, pulled.home, pulled.project), one);

  // CLAUDE_CONFIG_DIR: Claude Code reads <dir>/.claude.json; the App writes ~/.claude.json.
  const custom = world("claude-config-dir");
  await custom.appStarts();
  custom.applyApp();
  report(
    "claude | App settings with CLAUDE_CONFIG_DIR set",
    await claudeSees(claude, custom.home, custom.project, { claudeConfigDirectory: join(custom.home, ".claude") }),
  );
}

async function codexCases() {
  const upgraded = world("codex-app-only");
  await upgraded.installCodex();
  await upgraded.appStarts();
  const see = (place, options) => codexSees(codex, place.home, place.project, options);
  report("codex  | plugin kept, only the App upgraded", await see(upgraded), one);
  report("codex  | card", upgraded.card("codex"));
  report("codex  | pnpm check", upgraded.check("Codex"));
  report("codex  | preview while the plugin is enabled", { actions: upgraded.plan().actions });

  upgraded.cli(codex, "plugin", "remove", PLUGIN);
  upgraded.cli(codex, "plugin", "marketplace", "remove", "worklog-ai");
  report("codex  | plugin removed", await see(upgraded), none);
  report("codex  | config.toml after the removal", {
    text: readFileSync(join(upgraded.home, ".codex/config.toml"), "utf8"),
  });
  report("codex  | App settings applied", upgraded.applyApp());
  report("codex  | after the switch", await see(upgraded), one);
  report("codex  | after the switch, hooks trusted", await see(upgraded, { trustHooks: true }), one);
  report("codex  | card", upgraded.card("codex"));

  const both = world("codex-both");
  await both.appStarts();
  both.applyApp();
  await both.installCodex();
  report("codex  | App settings, then the plugin", await see(both));
  report("codex  | card", both.card("codex"));
  report("codex  | pnpm check", both.check("Codex"));
  report("codex  | preview", { actions: both.plan().actions, written: both.plan().mutations.length });
  const config = join(both.home, ".codex/config.toml");
  writeFileSync(
    config,
    readFileSync(config, "utf8").replace(/(\[plugins\."work-intelligence@worklog-ai"\]\nenabled = )true/, "$1false"),
  );
  report("codex  | both, then the plugin disabled (trust state left)", await see(both), one);
  report("codex  | card", both.card("codex"));
  report("codex  | pnpm check", both.check("Codex"));
  report("codex  | preview", { actions: both.plan().actions, written: both.plan().mutations.length });

  both.cli(codex, "plugin", "remove", PLUGIN);
  both.cli(codex, "plugin", "marketplace", "remove", "worklog-ai");
  report("codex  | then the plugin removed", await see(both), one);
  report("codex  | card", both.card("codex"));

  const pulled = world("codex-pulled");
  await pulled.installCodex();
  await pulled.appStarts();
  for (const path of ["plugins", ".claude-plugin", ".agents/plugins"])
    rmSync(join(pulled.checkout, path), { recursive: true });
  report("codex  | the marketplace checkout is updated to a version without the plugin", await see(pulled));
  report("codex  | plugin remove", pulled.cli(codex, "plugin", "remove", PLUGIN), { status: 0 });
  report("codex  | marketplace remove", pulled.cli(codex, "plugin", "marketplace", "remove", "worklog-ai"), {
    status: 0,
  });
}

try {
  await Promise.all([claudeCases(), codexCases()]);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
console.log(failed === 0 ? "all expectations met" : `${failed} expectation(s) failed`);
process.exitCode = failed === 0 ? 0 : 1;
