import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  applyAgentSetupPlan,
  createAgentSetupPlan,
  inspectAgentHooks,
  type AgentSetupPlan,
  type AgentSetupPlanOptions,
} from "@work-intelligence/agent-setup";
import {
  applied,
  EVENTS,
  hookFor,
  hooksOf,
  launcherPath,
  reminderOf,
  removed,
  same,
  serverFor,
  type Agent,
  type Json,
  type Place,
  type RecordEntry,
  type Run,
  type System,
  type World,
} from "./taken-over-oracle.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

interface Home {
  root: string;
  home: string;
  checkout: string;
  manifest: string;
  claudeJson: string;
  claudeSettings: string;
  codexConfig: string;
  codexHooks: string;
  database: string;
}

const HISTORIES = Number(process.env.SETUP_OWNER_HISTORIES ?? 160);
const SEED = Number(process.env.SETUP_OWNER_SEED ?? 726);
const STEPS = 7;
const AGENTS = ["claude", "codex"] as const;
const UNITS: Record<Agent, string> = { claude: "claude-code", codex: "codex" };
const made: string[] = [];
let clock = Date.parse("2026-12-25T00:00:00Z");

function write(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, typeof value === "string" ? value : JSON.stringify(value, null, 2) + "\n");
}

const text = (path: string): string => (existsSync(path) ? readFileSync(path, "utf8") : "");
const read = (path: string): Json => (existsSync(path) ? (JSON.parse(text(path)) as Json) : {});

function makeCheckout(folder: string): void {
  write(join(folder, ".agents/skills/work-intelligence/SKILL.md"), "# fixture\n");
  for (const name of ["index.js", "launcher.js", "finalize-reminder.js", "codex-finalize-reminder.js"]) {
    write(join(folder, "apps/mcp/dist", name), "//\n");
  }
}

function makeHome(): Home {
  const root = makeTemporaryDirectory("setup-owner-");
  made.push(root);
  const home = join(root, "home");
  const checkout = join(root, "checkout");
  mkdirSync(home, { recursive: true });
  makeCheckout(checkout);
  makeCheckout(join(root, "other"));
  const database = join(checkout, "data/work-intelligence.sqlite");
  write(database, "");
  return {
    root,
    home,
    checkout,
    database,
    manifest: join(home, ".work-intelligence-agent-setup.json"),
    claudeJson: join(home, ".claude.json"),
    claudeSettings: join(home, ".claude/settings.json"),
    codexConfig: join(home, ".codex/config.toml"),
    codexHooks: join(home, ".codex/hooks.json"),
  };
}

function removeHomes(): void {
  for (const root of made.splice(0)) rmSync(root, { recursive: true, force: true });
}

function runOf(home: Home, place: Place, system: System): Run {
  const repository = place.kind === "cli" ? place.at : home.checkout;
  // Comparing database files needs real paths, which a simulated Windows computer does not have.
  const database = place.kind === "app" && system === "linux" ? { database: home.database } : {};
  return { place, system, repository, ...database };
}

function optionsFor(home: Home, run: Run): AgentSetupPlanOptions {
  // Every plan gets its own time: a backup name holds the time and the content.
  const base = {
    homeDirectory: home.home,
    repositoryRoot: run.repository,
    platform: run.system,
    language: "en-US" as const,
    now: new Date((clock += 1000)),
  };
  if (run.place.kind === "cli") return base;
  return {
    ...base,
    target: {
      kind: "launcher",
      shimPath: launcherPath(run.place.at, run.system),
      skillSourcePath: join(home.checkout, ".agents/skills/work-intelligence/SKILL.md"),
    },
    ...(run.database ? { appDatabasePath: run.database } : {}),
  };
}

/** The options of the two real ways to remove: the App's and the command line's, neither with a target. */
function removalFor(home: Home, run: Run, random: Random): AgentSetupPlanOptions {
  const { target: _target, appDatabasePath: _database, ...base } = optionsFor(home, run);
  return { ...base, repositoryRoot: random.chance(0.5) ? home.home : home.checkout };
}

function apply(options: AgentSetupPlanOptions, mode: "install" | "uninstall" = "install"): AgentSetupPlan {
  const plan = createAgentSetupPlan(options, mode);
  const result = applyAgentSetupPlan(plan);
  if (!plan.conflicts.length && !result.applied) throw new Error(result.error ?? result.conflicts.join("; "));
  return plan;
}

function randomFrom(seed: number) {
  let state = seed >>> 0;
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 2 ** 32;
  };
  return {
    chance: (share: number): boolean => next() < share,
    pick: <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!,
  };
}

type Random = ReturnType<typeof randomFrom>;

const hooksFile = (home: Home, agent: Agent): string => (agent === "claude" ? home.claudeSettings : home.codexHooks);

function readServer(home: Home): Json | undefined {
  const source = text(home.codexConfig);
  const command = /^command = (".*")$/m.exec(source);
  const args = /^args = (\[.*\])$/m.exec(source);
  return command && args ? { command: JSON.parse(command[1]!), args: JSON.parse(args[1]!) } : undefined;
}

function writeServer(home: Home, server: Json | undefined, extra = ""): void {
  const body = server
    ? `[mcp_servers.work-intelligence]\ncommand = ${JSON.stringify(server.command)}\nargs = ${JSON.stringify(server.args)}\n${extra}`
    : "";
  write(home.codexConfig, `model = "fixture"\n${body}`);
}

function worldOf(home: Home): World {
  const components = (read(home.manifest).components ?? []) as RecordEntry[];
  return {
    claudeJson: read(home.claudeJson),
    claudeSettings: read(home.claudeSettings),
    codexHooks: read(home.codexHooks),
    codexServer: readServer(home),
    record: components.filter((entry) => entry.kind !== "file"),
  };
}

/** An event no hook is left in reads the same as no such event, and the record is a set. */
function settled(world: World): unknown {
  const sweep = (root: Json): Json => {
    const hooks = Object.fromEntries(
      Object.entries((root.hooks ?? {}) as Json).filter(([, groups]) => (groups as unknown[]).length > 0),
    );
    return { ...root, hooks };
  };
  return {
    claudeJson: { ...world.claudeJson, mcpServers: world.claudeJson.mcpServers ?? {} },
    claudeSettings: sweep(world.claudeSettings),
    codexHooks: sweep(world.codexHooks),
    codexServer: world.codexServer ?? null,
    record: [...world.record].sort((left, right) => left.id.localeCompare(right.id)),
  };
}

function seedHandWritten(home: Home, random: Random, system: System): void {
  const place: Place = { kind: "cli", at: system === "win32" ? "C:/work/checkout" : home.checkout };
  if (random.chance(0.8)) {
    write(home.claudeJson, {
      mcpServers: {
        other: { command: "x" },
        "work-intelligence": {
          ...(random.chance(0.4) ? { type: "stdio" } : {}),
          ...serverFor(place, system),
          ...(random.chance(0.6) ? { env: { MINE: "1" } } : {}),
          ...(random.chance(0.3) ? { timeout: 9 } : {}),
        },
      },
    });
  }
  // Taking over a Codex server needs the App's database to compare with.
  if (system === "linux" && random.chance(0.6)) {
    writeServer(home, serverFor(place, system), "startup_timeout_sec = 20\n");
  }
  for (const agent of AGENTS) {
    const hooks: Json = {};
    for (const [, event, matcher] of EVENTS[agent]) {
      if (!random.chance(0.5)) continue;
      const mine = { ...hookFor(place, agent, system), ...(random.chance(0.5) ? { timeout: 30 } : {}) };
      const beside = random.chance(0.4) ? [{ type: "command", command: "notify" }] : [];
      hooks[event] = [
        { ...(matcher ? { matcher: random.chance(0.8) ? matcher : "mine" } : {}), hooks: [...beside, mine] },
      ];
    }
    write(hooksFile(home, agent), { theme: "dark", hooks });
  }
}

const EDITS = [
  "timeout",
  "timeout",
  "sibling",
  "matcher",
  "copy",
  "stray",
  "repoint",
  "wrap",
  "wrap",
  "requote",
  "requote",
  "args",
  "server-args",
  "delete-hook",
  "env",
  "database",
  "server-repoint",
  "server-spelled",
  "server-delete",
  "codex-server",
  "lose-record",
] as const;

/** The same launcher call written in other ways, or with something around it. */
function rewritten(command: string, random: Random, kind: "wrap" | "requote"): string {
  if (kind === "requote") {
    return random.chance(0.5) ? command.replaceAll(/['"]/g, "") : command.replaceAll("'", '"');
  }
  return random.pick([`${command} || true`, `${command} 2>/dev/null`, `true && ${command}`]);
}

function edit(home: Home, random: Random, system: System, places: readonly Place[]): string {
  const agent = random.pick(AGENTS);
  const path = hooksFile(home, agent);
  const root = read(path);
  const [, event, matcher] = random.pick(EVENTS[agent]);
  const groups = (((root.hooks ??= {}) as Json)[event] ??= []) as Json[];
  const holds = (hook: Json): boolean => reminderOf(hook, agent) !== undefined;
  const group = groups.find((item) => ((item.hooks ?? []) as Json[]).some(holds));
  const hook = ((group?.hooks ?? []) as Json[]).find(holds);
  const claude = read(home.claudeJson);
  const server = (claude.mcpServers as Json | undefined)?.["work-intelligence"] as Json | undefined;
  const kind = random.pick(EDITS);
  if (kind === "timeout" && hook) hook.timeout = random.pick([5, 60]);
  if (kind === "sibling" && group) (group.hooks as Json[]).push({ type: "command", command: "beside" });
  if (kind === "matcher" && group) group.matcher = random.pick(["changed", ".*"]);
  if (kind === "copy" && group) groups.push(structuredClone(group));
  if (kind === "stray") {
    const stray = hookFor(random.pick(places), agent, system, random.chance(0.3));
    groups.push({ ...(matcher ? { matcher } : {}), hooks: [stray] });
  }
  if (kind === "repoint" && hook) {
    delete hook.shell;
    Object.assign(hook, hookFor(random.pick(places), agent, system, random.chance(0.3)));
  }
  // The App's PowerShell string is two commands around the call; editing around it is not simulated.
  if ((kind === "wrap" || kind === "requote") && hook && !String(hook.command).includes("\n")) {
    hook.command = rewritten(String(hook.command), random, kind);
  }
  // Wrapped as well: an argument added to a taken-over hook whose command still equals the record is not judged.
  if (kind === "args" && hook && !String(hook.command).includes("\n")) {
    hook.command = rewritten(String(hook.command), random, "wrap");
    hook.args = ["--mine"];
  }
  if (kind === "delete-hook" && group) (root.hooks as Json)[event] = groups.filter((item) => item !== group);
  write(path, root);
  if (kind === "env" && server) server.env = { ...(server.env as Json | undefined), ADDED: random.pick(["1", "2"]) };
  if (kind === "database" && server) {
    const value = random.chance(0.7) ? home.database : join(home.root, "other/x.sqlite");
    server.env = { ...(server.env as Json | undefined), WORK_INTELLIGENCE_DB: value };
  }
  if (kind === "server-repoint" && server) Object.assign(server, serverFor(random.pick(places), system));
  if (kind === "server-spelled" && server && system === "linux") {
    server.command = String(server.command).replace("/bin/", "//bin/");
  }
  if (kind === "server-args" && server) server.args = [...(server.args as string[]), "--mine"];
  if (kind === "server-delete" && server) delete (claude.mcpServers as Json)["work-intelligence"];
  if (server) write(home.claudeJson, claude);
  if (kind === "codex-server") {
    const next = random.chance(0.5) ? undefined : serverFor(random.pick(places), system);
    if (next && system === "linux" && random.chance(0.4))
      next.command = String(next.command).replace("/bin/", "//bin/");
    writeServer(home, next);
  }
  if (kind === "lose-record") rmSync(home.manifest, { force: true });
  return kind;
}

/** Every field of every hook but the two that point somewhere. */
function hookFields(world: World): string[] {
  return AGENTS.flatMap((agent) =>
    EVENTS[agent].flatMap(([, event]) =>
      hooksOf(agent === "claude" ? world.claudeSettings : world.codexHooks, event).map((hook) => {
        const { command: _command, shell: _shell, ...rest } = hook;
        return `${agent} ${event} ${JSON.stringify(rest)}`;
      }),
    ),
  );
}

const reminders = (world: World, agent: Agent, event: string): number =>
  hooksOf(agent === "claude" ? world.claudeSettings : world.codexHooks, event).filter(
    (hook) => reminderOf(hook, agent) !== undefined,
  ).length;

/** The states the status check gives the events, for the Agents setup did not leave alone. */
function statuses(home: Home, run: Run, kept: readonly string[]): string[] {
  const shimPath = run.place.kind === "app" ? launcherPath(run.place.at, run.system) : undefined;
  const found = inspectAgentHooks({
    homeDirectory: home.home,
    repositoryRoot: run.repository,
    platform: run.system,
    ...(shimPath ? { shimPath } : {}),
  });
  return (["claude-code", "codex"] as const)
    .filter((id) => !kept.includes(id))
    .flatMap((id) => found[id].events)
    .map((event) => event.state);
}

afterEach(removeHomes);

describe("random histories of taking over, moving, editing and removing", () => {
  // The simulated Linux computer compares real database paths, which a Windows host cannot spell that way.
  const systems: System[] = process.platform === "win32" ? ["win32"] : ["linux", "win32"];

  it.each(systems)(
    "leaves what the oracle says on %s",
    (system) => {
      const seen = { applies: 0, moved: 0, kept: 0, adoptedMoves: 0, removals: 0, noted: 0 };
      for (let index = 0; index < HISTORIES; index += 1) {
        const random = randomFrom(SEED * 100_003 + index + (system === "win32" ? 5_000_000 : 0));
        const home = makeHome();
        const places: Place[] = [
          { kind: "app", at: "a" },
          { kind: "app", at: "b" },
          { kind: "app", at: "c" },
          // A Windows checkout needs a drive path, which this computer cannot hold.
          ...(system === "win32"
            ? []
            : [home.checkout, join(home.root, "other")].map((at): Place => ({ kind: "cli", at }))),
        ];
        const log: string[] = [];
        seedHandWritten(home, random, system);
        if (random.chance(0.75)) {
          const root = system === "win32" ? "C:/work/checkout" : home.checkout;
          apply({ ...optionsFor(home, runOf(home, places[0]!, system)), adopt: { repositoryRoots: [root] } });
          log.push("adopt a");
        }
        for (let step = 0; step < STEPS; step += 1) {
          if (random.chance(0.45)) {
            log.push(edit(home, random, system, places));
            continue;
          }
          const removing = random.chance(0.12);
          const apps = places.slice(0, 3);
          const place = random.pick(removing || random.chance(0.8) ? apps : places);
          const run = runOf(home, place, system);
          log.push(`${removing ? "remove" : "apply"} ${place.at}`);
          const before = worldOf(home);
          const bytes = AGENTS.map((agent) => text(hooksFile(home, agent)));
          const want = removing ? removed(before) : applied(before, run);
          const plan = removing ? apply(removalFor(home, run, random), "uninstall") : apply(optionsFor(home, run));
          const after = worldOf(home);
          const where = `history ${index} ${system}: ${log.join(" > ")}`;
          const kept = plan.units.filter((unit) => unit.conflicts.length > 0).map((unit) => unit.id);

          expect(plan.conflicts, where).toEqual([]);
          expect(kept, where).toEqual(want.kept.map((agent) => UNITS[agent]));
          expect(settled(after), where).toEqual(settled(want.world));
          AGENTS.forEach((agent, position) => {
            if (want.kept.includes(agent)) expect(text(hooksFile(home, agent)), where).toBe(bytes[position]);
          });
          if (removing) {
            seen.removals += 1;
            continue;
          }
          const fields = hookFields(after);
          for (const field of hookFields(before)) {
            const found = fields.indexOf(field);
            expect(found, `${where} lost ${field}`).toBeGreaterThanOrEqual(0);
            fields.splice(found, 1);
          }
          for (const agent of AGENTS) {
            for (const [, event] of EVENTS[agent]) {
              if (event === "PostToolUse") continue;
              const had = reminders(before, agent, event);
              expect(reminders(after, agent, event), `${where} ${event}`).toBeLessThanOrEqual(Math.max(1, had));
            }
          }
          const again = createAgentSetupPlan(optionsFor(home, run));
          expect(
            again.mutations.map((mutation) => mutation.path),
            `${where} again`,
          ).toEqual([]);
          // Every event the status check calls missing is one the plan still says, so "up to date" never hides one.
          const missing = statuses(home, run, kept).filter((state) => state === "missing");
          expect(again.notes.length, `${where} status`).toBeGreaterThanOrEqual(missing.length);
          seen.noted += again.notes.length;

          seen.applies += 1;
          if (want.kept.length) seen.kept += 1;
          if (!same(settled(before), settled(after))) seen.moved += 1;
          if (before.record.some((entry) => entry.adopted) && !same(before.record, after.record))
            seen.adoptedMoves += 1;
        }
        removeHomes();
      }
      // The histories must keep reaching every kind of outcome.
      expect(seen.applies).toBeGreaterThan(HISTORIES);
      expect(Math.min(seen.moved, seen.kept, seen.adoptedMoves, seen.removals, seen.noted)).toBeGreaterThan(
        HISTORIES / 10,
      );
    },
    300_000,
  );
});
