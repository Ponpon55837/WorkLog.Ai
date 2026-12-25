import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  applyAgentSetupPlan,
  createAgentSetupPlan,
  type AgentSetupPlan,
  type AgentSetupPlanOptions,
} from "@work-intelligence/agent-setup";

export type Json = Record<string, unknown>;

export interface Home {
  root: string;
  home: string;
  checkout: string;
  manifest: string;
  claudeJson: string;
  claudeSettings: string;
  codexConfig: string;
  codexHooks: string;
  /** An App whose launcher lives in `place`. */
  app: (place: string, extra?: Partial<AgentSetupPlanOptions>) => AgentSetupPlanOptions;
  /** `pnpm setup:agents` run from the checkout in `folder`. */
  cli: (folder?: string, extra?: Partial<AgentSetupPlanOptions>) => AgentSetupPlanOptions;
}

export const ACTION = { claude: "claude-finalize-reminder", codex: "codex-finalize-reminder" } as const;

const made: string[] = [];

export function shim(place: string): string {
  return `/opt/${place}/bin/work-intelligence-launcher`;
}

export function shimHook(place: string, action: string): Json {
  return { type: "command", command: `'${shim(place)}' ${action}` };
}

export function write(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, typeof value === "string" ? value : JSON.stringify(value, null, 2) + "\n");
}

export function read(path: string): Json {
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as Json) : {};
}

export function text(path: string): string {
  return existsSync(path) ? readFileSync(path, "utf8") : "";
}

export function makeCheckout(folder: string): void {
  write(join(folder, ".agents/skills/work-intelligence/SKILL.md"), "# fixture\n");
  for (const name of ["index.js", "launcher.js", "finalize-reminder.js", "codex-finalize-reminder.js"]) {
    write(join(folder, "apps/mcp/dist", name), "//\n");
  }
}

let clock = Date.parse("2026-12-25T00:00:00Z");

export function makeHome(): Home {
  const root = mkdtempSync(join(tmpdir(), "setup-owner-"));
  made.push(root);
  const home = join(root, "home");
  const checkout = join(root, "checkout");
  mkdirSync(home, { recursive: true });
  makeCheckout(checkout);
  // Every plan gets its own time: a backup name holds the time and the content.
  const base = (): Pick<AgentSetupPlanOptions, "homeDirectory" | "platform" | "language" | "now"> => ({
    homeDirectory: home,
    platform: "linux",
    language: "en-US",
    now: new Date((clock += 1000)),
  });
  return {
    root,
    home,
    checkout,
    manifest: join(home, ".work-intelligence-agent-setup.json"),
    claudeJson: join(home, ".claude.json"),
    claudeSettings: join(home, ".claude/settings.json"),
    codexConfig: join(home, ".codex/config.toml"),
    codexHooks: join(home, ".codex/hooks.json"),
    app: (place, extra = {}) => ({
      ...base(),
      repositoryRoot: checkout,
      target: {
        kind: "launcher",
        shimPath: shim(place),
        skillSourcePath: join(checkout, ".agents/skills/work-intelligence/SKILL.md"),
      },
      ...extra,
    }),
    cli: (folder = checkout, extra = {}) => ({ ...base(), repositoryRoot: folder, ...extra }),
  };
}

export function removeHomes(): void {
  for (const root of made.splice(0)) rmSync(root, { recursive: true, force: true });
}

export function apply(options: AgentSetupPlanOptions, mode: "install" | "uninstall" = "install"): AgentSetupPlan {
  const plan = createAgentSetupPlan(options, mode);
  const result = applyAgentSetupPlan(plan);
  if (!plan.conflicts.length && !result.applied) throw new Error(result.error ?? result.conflicts.join("; "));
  return plan;
}

export function kept(plan: AgentSetupPlan): string[] {
  return [...plan.conflicts, ...plan.units.flatMap((unit) => unit.conflicts)];
}

export function commandsOf(path: string, event: string): string[] {
  const groups = ((read(path).hooks as Json | undefined)?.[event] ?? []) as Json[];
  return groups
    .flatMap((group) => (Array.isArray(group.hooks) ? (group.hooks as Json[]) : [group]))
    .map((hook) => String(hook.command));
}

export function remindersOf(path: string, event: string): string[] {
  return commandsOf(path, event).filter((command) => command.includes("finalize-reminder"));
}
