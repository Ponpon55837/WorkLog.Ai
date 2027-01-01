/**
 * Random histories of the App and the command line, each seeing its own CLAUDE_CONFIG_DIR and CODEX_HOME, held against a
 * truth written without product code: one location per Agent, set where the caller that wrote its first item reads,
 * cleared with its last item, and otherwise unchanged (undo and recovery bring back what was there before).
 */
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { isAbsolute, join, sep } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  applyAgentSetupPlan,
  applyAgentSetupTransaction,
  claudeLocation,
  createAgentSetupPlan,
  recoverAgentSetupJournal,
  undoAgentSetupOperation,
  type AgentSetupPlanOptions,
} from "../../packages/agent-setup/src/index.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const HISTORIES = Number(process.env.SETUP_HISTORIES ?? 60);
const AGENTS = ["claude", "codex"] as const;
type Agent = (typeof AGENTS)[number];
type Surface = "app" | "cli";

interface Env {
  claude?: string;
  codex?: string;
}

interface Location {
  dir: string;
  /** Claude Code only: the file its MCP entry is in. */
  mcp?: string;
}

interface Item {
  agent: Agent;
  kind: string;
  path: string;
}

let roots: string[] = [];

afterEach(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
  roots = [];
});

function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeWorld() {
  const root = makeTemporaryDirectory("wi-history-");
  roots.push(root);
  const state = join(root, "state");
  const home = join(state, "home");
  const world = {
    root,
    state,
    home,
    repository: join(root, "checkout"),
    shim: join(root, "bin", "work-intelligence-launcher"),
    skill: join(root, "SKILL.md"),
    journal: join(state, "journal", "journal.json"),
    record: join(home, ".work-intelligence-agent-setup.json"),
    claude: [undefined, join(state, "d1"), join(state, "d2"), join(home, ".claude"), "rel/claude"],
    codex: [undefined, join(state, "c1"), join(state, "c2"), join(home, ".codex"), ""],
  };
  const repositoryFiles = ["index", "launcher", "finalize-reminder", "codex-finalize-reminder"];
  for (const dir of [join(home, ".claude"), join(home, ".codex"), join(world.repository, "apps/mcp/dist")]) {
    mkdirSync(dir, { recursive: true });
  }
  mkdirSync(join(world.repository, ".agents/skills/work-intelligence"), { recursive: true });
  mkdirSync(join(root, "bin"));
  for (const name of repositoryFiles) writeFileSync(join(world.repository, `apps/mcp/dist/${name}.js`), "//\n");
  writeFileSync(join(world.repository, ".agents/skills/work-intelligence/SKILL.md"), "# skill\n");
  writeFileSync(world.skill, "# skill\n");
  writeFileSync(world.shim, "#!/bin/sh\n");
  chmodSync(world.shim, 0o755);
  return world;
}

type World = ReturnType<typeof makeWorld>;

/** What each surface passes: the App only the Claude folder, the command line both variables. */
function options(world: World, surface: Surface, env: Env): AgentSetupPlanOptions {
  const claude = claudeLocation({ ...(env.claude === undefined ? {} : { CLAUDE_CONFIG_DIR: env.claude }) });
  const base = { homeDirectory: world.home, language: "zh-TW" as const, ...claude };
  if (surface === "app") {
    const target = { kind: "launcher" as const, shimPath: world.shim, skillSourcePath: world.skill };
    return { ...base, repositoryRoot: world.home, target };
  }
  const codex = env.codex?.trim();
  return { ...base, repositoryRoot: world.repository, ...(codex ? { codexHomeDirectory: codex } : {}) };
}

/** Where that surface reads, written out again. */
function reads(world: World, surface: Surface, env: Env): Record<Agent, Location> {
  const custom = env.claude !== undefined && isAbsolute(env.claude) ? env.claude : undefined;
  const dir = custom ?? join(world.home, ".claude");
  const codex = surface === "cli" && env.codex ? env.codex : join(world.home, ".codex");
  return { claude: { dir, mcp: join(custom ?? world.home, ".claude.json") }, codex: { dir: codex } };
}

function text(path: string): string {
  return existsSync(path) ? readFileSync(path, "utf8") : "";
}

/** Every installer-owned item on disk. The user writes nothing in these histories. */
function items(world: World): Item[] {
  const found: Item[] = [];
  const add = (agent: Agent, kind: string, path: string, marker: string) => {
    if (text(path).includes(marker)) found.push({ agent, kind, path });
  };
  const claudeDirs = world.claude.flatMap((dir) => (dir && isAbsolute(dir) ? [dir] : []));
  for (const path of new Set([world.home, ...claudeDirs].map((dir) => join(dir, ".claude.json")))) {
    add("claude", "mcp", path, '"work-intelligence"');
  }
  for (const dir of new Set([join(world.home, ".claude"), ...claudeDirs])) {
    add("claude", "hooks", join(dir, "settings.json"), "finalize-reminder");
    add("claude", "skill", join(dir, "skills/work-intelligence/SKILL.md"), "# skill");
  }
  for (const dir of new Set([join(world.home, ".codex"), ...world.codex.flatMap((dir) => (dir ? [dir] : []))])) {
    add("codex", "mcp", join(dir, "config.toml"), "mcp_servers.work-intelligence");
    add("codex", "hooks", join(dir, "hooks.json"), "finalize-reminder");
    add("codex", "legacy", join(dir, "skills/work-intelligence/SKILL.md"), "# skill");
  }
  add("codex", "canonical", join(world.home, ".agents/skills/work-intelligence/SKILL.md"), "# skill");
  return found;
}

function atLocation(item: Item, location: Location): boolean {
  if (item.kind === "canonical") return true;
  if (item.agent === "claude" && item.kind === "mcp") return item.path === location.mcp;
  return item.path.startsWith(`${location.dir}${sep}`);
}

/** The App dies right after its k-th write: what is on disk at that moment is what is there afterwards. */
function crash(world: World, plan: ReturnType<typeof createAgentSetupPlan>, k: number): boolean {
  if (plan.mutations.length === 0 || plan.conflicts.length > 0) return false;
  const frozen = join(world.root, "frozen");
  applyAgentSetupTransaction(plan, {
    journalPath: world.journal,
    afterWrite: (_mutation, index) => {
      if (index === Math.min(k, plan.mutations.length - 1)) cpSync(world.state, frozen, { recursive: true });
    },
  });
  if (!existsSync(frozen)) return false;
  rmSync(world.state, { recursive: true, force: true });
  cpSync(frozen, world.state, { recursive: true });
  rmSync(frozen, { recursive: true, force: true });
  return true;
}

function history(seed: number): { violations: string[]; log: string[] } {
  const rand = random(seed);
  const pick = <T>(list: readonly T[]): T => list[Math.floor(rand() * list.length)]!;
  const world = makeWorld();
  const anyEnv = (): Env => ({ claude: pick(world.claude), codex: pick(world.codex) });
  const env: Record<Surface, Env> = { app: {}, cli: {} };
  const truth: Partial<Record<Agent, Location>> = {};
  let journalBefore: Partial<Record<Agent, Location>> = {};
  const log: string[] = [];
  const violations: string[] = [];
  const steps = 4 + Math.floor(rand() * 9);
  for (let step = 0; step < steps && violations.length === 0; step += 1) {
    for (const surface of ["app", "cli"] as const) if (rand() < 0.35) env[surface] = anyEnv();
    const surface: Surface = rand() < 0.55 ? "app" : "cli";
    const agents = pick([["claude-code", "codex"], ["claude-code"], ["codex"]] as const);
    const roll = rand();
    const appOperation = roll < 0.45 ? "install" : roll < 0.65 ? "uninstall" : roll < 0.85 ? "undo" : "crash";
    const operation = surface === "app" ? appOperation : roll < 0.65 ? "install" : "uninstall";
    const before = { ...truth };
    let note: string;
    if (operation === "undo") {
      const undone = undoAgentSetupOperation(world.journal, { homeDirectory: world.home });
      note = `${undone.status} ${undone.code ?? ""}`;
    } else {
      const mode = operation === "crash" ? pick(["install", "uninstall"] as const) : operation;
      const selected = mode === "install" ? { agents } : {};
      const plan = createAgentSetupPlan({ ...options(world, surface, env[surface]), ...selected }, mode);
      if (operation === "crash") {
        note = `${mode} did not write`;
        if (crash(world, plan, Math.floor(rand() * 8))) {
          if (rand() < 0.5) env.app = anyEnv();
          const recovered = recoverAgentSetupJournal(world.journal, { homeDirectory: world.home });
          note = `${mode} crashed, ${recovered.status}`;
          if (recovered.status !== "recovered") violations.push(`recovery refused: ${recovered.code ?? ""}`);
          journalBefore = before;
        }
      } else if (surface === "cli") {
        note = applyAgentSetupPlan(plan).applied ? "applied" : "not applied";
      } else {
        const result = applyAgentSetupTransaction(plan, { journalPath: world.journal });
        note = result.outcome;
        if (result.outcome === "committed" && plan.mutations.length > 0) journalBefore = before;
      }
    }
    const shown = JSON.stringify(env[surface]).replaceAll(world.state, "");
    log.push(`${step} ${surface} ${operation} ${agents.join("+")} ${shown} -> ${note}`);

    const now = items(world);
    if (now.some((item) => item.kind !== "canonical") && !existsSync(world.record)) {
      violations.push("items without a record");
    }
    for (const agent of AGENTS) {
      const mine = now.filter((item) => item.agent === agent);
      if (mine.length === 0) {
        delete truth[agent];
        continue;
      }
      if (!truth[agent]) {
        const restored = operation === "undo" ? journalBefore[agent] : before[agent];
        const location = operation === "undo" ? restored : (restored ?? reads(world, surface, env[surface])[agent]);
        if (location) truth[agent] = location;
        else violations.push(`${agent} items appeared from nowhere`);
      }
      const location = truth[agent];
      for (const item of mine) {
        if (location && !atLocation(item, location)) violations.push(`misplaced ${agent} ${item.kind} ${item.path}`);
      }
      if (new Set(mine.map((item) => item.kind)).size !== mine.length) violations.push(`${agent} has an item twice`);
    }
  }
  if (violations.length === 0) {
    const plan = createAgentSetupPlan(options(world, "cli", anyEnv()), "uninstall");
    applyAgentSetupPlan(plan);
    if (items(world).length > 0) violations.push(`left after removal: ${plan.conflicts.join(" | ")}`);
    if (existsSync(world.record)) violations.push("record left after removal");
  }
  return { violations, log };
}

describe("any history of setup, removal, undo and recovery, with the variables changing under it", () => {
  it(`leaves one of each item, at one location per Agent, and nothing after removal (${HISTORIES} histories)`, () => {
    const failed: string[] = [];
    for (let seed = 1; seed <= HISTORIES; seed += 1) {
      const { violations, log } = history(seed);
      if (violations.length > 0) failed.push(`seed ${seed}\n${log.join("\n")}\n=> ${violations.join("\n=> ")}`);
    }
    expect(failed.slice(0, 2)).toEqual([]);
    expect(failed).toHaveLength(0);
  }, 600_000);
});
