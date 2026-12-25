import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  applyAgentSetupTransaction,
  createAgentSetupPlan,
  undoAgentSetupOperation,
  type AgentSetupPlanOptions,
} from "@work-intelligence/agent-setup";
import { apply, makeCheckout, makeHome, read, removeHomes, text, write, type Home, type Json } from "./home.js";
import {
  EVENTS,
  applied,
  hookFor,
  hooksOf,
  launcherPath,
  reminderPlace,
  same,
  serverFor,
  type Agent,
  type Place,
  type RecordEntry,
  type System,
  type World,
} from "./oracle.js";

const HISTORIES = Number(process.env.SETUP_OWNER_HISTORIES ?? 700);
const SEED = Number(process.env.SETUP_OWNER_SEED ?? 726);
const STEPS = 7;
const AGENTS = ["claude", "codex"] as const;

afterEach(removeHomes);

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

function hooksFile(home: Home, agent: Agent): string {
  return agent === "claude" ? home.claudeSettings : home.codexHooks;
}

function databaseOf(home: Home): string {
  return join(home.checkout, "data/work-intelligence.sqlite");
}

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

function recordOf(home: Home): RecordEntry[] {
  const components = (read(home.manifest).components ?? []) as RecordEntry[];
  return components.filter((entry) => entry.kind !== "file");
}

function worldOf(home: Home): World {
  return {
    claudeJson: read(home.claudeJson),
    claudeSettings: read(home.claudeSettings),
    codexHooks: read(home.codexHooks),
    codexServer: readServer(home),
    record: recordOf(home),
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
  // Taking over a Codex server needs the App's database to compare with, which a Windows path cannot name here.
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

function edit(home: Home, random: Random, system: System, places: readonly Place[]): string {
  const agent = random.pick(AGENTS);
  const path = hooksFile(home, agent);
  const root = read(path);
  const [, event, matcher] = random.pick(EVENTS[agent]);
  const groups = (((root.hooks ??= {}) as Json)[event] ??= []) as Json[];
  const group = groups.find((item) =>
    ((item.hooks ?? []) as Json[]).some((hook) => reminderPlace(hook, agent) !== undefined),
  );
  const hook = ((group?.hooks ?? []) as Json[]).find((item) => reminderPlace(item, agent) !== undefined);
  const claude = read(home.claudeJson);
  const server = (claude.mcpServers as Json | undefined)?.["work-intelligence"] as Json | undefined;
  const kind = random.pick([
    "timeout",
    "timeout",
    "sibling",
    "matcher",
    "copy",
    "stray",
    "repoint",
    "delete-hook",
    "env",
    "env",
    "server-repoint",
    "server-delete",
    "codex-server",
    "lose-record",
  ]);
  if (kind === "timeout" && hook) hook.timeout = random.pick([5, 60]);
  if (kind === "sibling" && group) (group.hooks as Json[]).push({ type: "command", command: "beside" });
  if (kind === "matcher" && group) group.matcher = "changed";
  if (kind === "copy" && group) groups.push(structuredClone(group));
  if (kind === "stray") {
    const stray = hookFor(random.pick(places), agent, system, random.chance(0.3));
    groups.push({ ...(matcher ? { matcher } : {}), hooks: [stray] });
  }
  if (kind === "repoint" && hook) {
    delete hook.shell;
    Object.assign(hook, hookFor(random.pick(places), agent, system, random.chance(0.3)));
  }
  if (kind === "delete-hook" && group) (root.hooks as Json)[event] = groups.filter((item) => item !== group);
  write(path, root);
  if (kind === "env" && server) server.env = { ...(server.env as Json | undefined), ADDED: random.pick(["1", "2"]) };
  if (kind === "server-repoint" && server) Object.assign(server, serverFor(random.pick(places), system));
  if (kind === "server-delete" && server) delete (claude.mcpServers as Json)["work-intelligence"];
  if (server) write(home.claudeJson, claude);
  if (kind === "codex-server") {
    writeServer(home, random.chance(0.5) ? undefined : serverFor(random.pick(places), system));
  }
  if (kind === "lose-record") rmSync(home.manifest, { force: true });
  return kind;
}

/** What a user wrote: everything but the fields that point a reminder or the server somewhere. */
function userFields(world: World): unknown {
  const server = (world.claudeJson.mcpServers as Json | undefined)?.["work-intelligence"] as Json | undefined;
  const { command: _command, args: _args, ...rest } = server ?? {};
  return rest;
}

const reminders = (world: World, agent: Agent, event: string): number =>
  hooksOf(agent === "claude" ? world.claudeSettings : world.codexHooks, event).filter(
    (hook) => reminderPlace(hook, agent) !== undefined,
  ).length;

function optionsFor(home: Home, place: Place, system: System): AgentSetupPlanOptions {
  if (place.kind === "cli") return home.cli(place.at, { platform: system });
  const app = home.app(place.at, { platform: system });
  if (app.target?.kind !== "launcher") throw new Error("expected a launcher");
  const target = { ...app.target, shimPath: launcherPath(place.at, system) };
  return { ...app, target, ...(system === "linux" ? { appDatabasePath: databaseOf(home) } : {}) };
}

describe("one apply leaves what the oracle says", () => {
  it.each(["linux", "win32"] as const)("random histories on %s", (system) => {
    const seen = { applies: 0, moved: 0, kept: 0, adoptedMoves: 0, lostRecords: 0 };
    for (let index = 0; index < HISTORIES; index += 1) {
      const random = randomFrom(SEED * 100_003 + index + (system === "win32" ? 5_000_000 : 0));
      const home = makeHome();
      const other = join(home.root, "other");
      makeCheckout(other);
      write(databaseOf(home), "");
      const places: Place[] = [
        { kind: "app", at: "a" },
        { kind: "app", at: "b" },
        { kind: "app", at: "c" },
        // A Windows checkout needs a drive path, which this computer cannot hold.
        ...(system === "win32" ? [] : [home.checkout, other].map((at): Place => ({ kind: "cli", at }))),
      ];
      const log: string[] = [];
      seedHandWritten(home, random, system);
      if (random.chance(0.75)) {
        const root = system === "win32" ? "C:/work/checkout" : home.checkout;
        apply({ ...optionsFor(home, places[0]!, system), adopt: { repositoryRoots: [root] } });
        log.push("adopt a");
      }
      for (let step = 0; step < STEPS; step += 1) {
        if (random.chance(0.45)) {
          log.push(edit(home, random, system, places));
          continue;
        }
        if (random.chance(0.06)) {
          apply(home.cli(home.checkout, { platform: "linux" }), "uninstall");
          log.push("uninstall");
          continue;
        }
        const place = random.pick(places.slice(0, random.chance(0.8) ? 3 : places.length));
        log.push(`apply ${place.at}`);
        const before = worldOf(home);
        const bytes = AGENTS.map((agent) => text(hooksFile(home, agent)));
        const want = applied(before, place, system);
        const plan = apply(optionsFor(home, place, system));
        const after = worldOf(home);
        const where = `seed ${index} ${system}: ${log.join(" > ")}`;
        const kept = plan.units.filter((unit) => unit.conflicts.length > 0).map((unit) => unit.id);

        expect(kept, where).toEqual(want.kept.map((agent) => (agent === "claude" ? "claude-code" : "codex")));
        expect(settled(after), where).toEqual(settled(want.world));
        AGENTS.forEach((agent, position) => {
          if (want.kept.includes(agent)) expect(text(hooksFile(home, agent)), where).toBe(bytes[position]);
          for (const [, event] of EVENTS[agent]) {
            const had = reminders(before, agent, event);
            if (event !== "PostToolUse") {
              expect(reminders(after, agent, event), `${where} ${event}`).toBeLessThanOrEqual(Math.max(1, had));
            }
          }
        });
        const adoptedServer = before.record.some((entry) => entry.id === "claudeMcp" && entry.adopted);
        if (adoptedServer && (before.claudeJson.mcpServers as Json)["work-intelligence"]) {
          expect(userFields(after), where).toEqual(userFields(before));
        }
        const again = createAgentSetupPlan(optionsFor(home, place, system));
        expect(again.mutations, `${where} again`).toEqual([]);

        seen.applies += 1;
        if (want.kept.length) seen.kept += 1;
        if (!same(settled(before), settled(after))) seen.moved += 1;
        if (before.record.some((entry) => entry.adopted) && !same(before.record, after.record)) seen.adoptedMoves += 1;
        if (log.includes("lose-record")) seen.lostRecords += 1;
      }
      removeHomes();
    }
    expect(seen.applies).toBeGreaterThan(HISTORIES);
    expect(Math.min(seen.moved, seen.kept, seen.adoptedMoves, seen.lostRecords)).toBeGreaterThan(HISTORIES / 10);
    if (process.env.SETUP_OWNER_REPORT) write(`${process.env.SETUP_OWNER_REPORT}.${system}.json`, seen);
  });
});

describe("a removal undone only in part", () => {
  it("keeps saying which folders the record is for", () => {
    let partial = 0;
    for (let index = 0; index < HISTORIES / 5; index += 1) {
      const random = randomFrom(SEED * 7 + index);
      const home = makeHome();
      const own = random.chance(0.7);
      const folders = own
        ? { codexHomeDirectory: join(home.root, "cx"), claudeConfigDirectory: join(home.root, "cl") }
        : {};
      apply(home.cli(home.checkout, folders));
      const before = read(home.manifest);
      const journalPath = join(home.home, ".journal.json");
      const removal = createAgentSetupPlan(home.cli(home.checkout, folders), "uninstall");
      expect(applyAgentSetupTransaction(removal, { journalPath }).outcome).toBe("committed");
      const targets = removal.mutations.map((mutation) => mutation.path).filter((path) => path !== home.manifest);
      for (const path of targets) if (random.chance(0.2)) write(path, '{"changed": true}\n');
      const undone = undoAgentSetupOperation(journalPath, { homeDirectory: home.home, ...folders });
      if (undone.status === "undone") expect(read(home.manifest)).toEqual(before);
      else if (existsSync(home.manifest)) {
        partial += 1;
        const { components, ...head } = read(home.manifest);
        const { components: all, ...headBefore } = before;
        expect(head).toEqual(headBefore);
        for (const entry of components as RecordEntry[]) expect(all).toContainEqual(entry);
        const elsewhere = createAgentSetupPlan(
          home.cli(home.checkout, { codexHomeDirectory: join(home.root, "cx2"), claudeConfigDirectory: join(home.root, "cl2") }),
        );
        expect(elsewhere.conflicts.length).toBeGreaterThan(0);
      }
      removeHomes();
    }
    expect(partial).toBeGreaterThan(HISTORIES / 50);
  });
});

it("reads the files it wrote", () => {
  const home = makeHome();
  apply(home.app("a"));
  expect(readFileSync(home.codexConfig, "utf8")).toContain("work-intelligence");
  expect(readServer(home)).toEqual(serverFor({ kind: "app", at: "a" }, "linux"));
});
