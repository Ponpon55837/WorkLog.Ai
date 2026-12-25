// Random histories against the real package code, in throw-away home folders.
//   node model.mjs --variant=prototype --seed=1 --histories=10000 [--from=0] [--only=<history>] [--stop=1] [--gaps]
/* global Buffer, URL, structuredClone */
import { createHash } from "node:crypto";
import fs from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { build } from "./build.mjs";

const args = Object.fromEntries(process.argv.slice(2).map((a) => a.replace(/^--/, "").split("=")));
const variant = args.variant ?? "prototype";
const seed = Number(args.seed ?? 1);
const histories = Number(args.histories ?? 1000);
const stopAt = Number(args.stop ?? Infinity);
const STEPS = Number(args.steps ?? 9);
// Gaps the code already has without units (existing-gaps.mjs shows each on the base commit). An install that would
// start from exactly such a state is skipped and counted; --gaps runs it anyway.
const WITH_GAPS = "gaps" in args;

// --- a process that dies: from the k-th change of the disk on, nothing reaches it any more ---------------------------
const real = { ...fs };
let fault = null; // { at, count, crash, fired }
const CHANGES = ["renameSync", "unlinkSync", "linkSync", "mkdirSync", "rmSync", "rmdirSync", "openSync", "writeSync"];
for (const name of CHANGES) {
  fs[name] = (...a) => {
    if (!fault || (name === "openSync" && a[1] === "r")) return real[name](...a);
    if (fault.fired && fault.crash) throw new Error("dead");
    fault.count += 1;
    if (fault.count === fault.at) {
      fault.fired = true;
      // A torn write: half of the bytes reach the temporary file.
      if (name === "writeSync" && Buffer.isBuffer(a[1])) real.writeSync(a[0], a[1], 0, Math.floor(a[1].length / 2));
      throw new Error(fault.crash ? "dead" : "disk error");
    }
    return real[name](...a);
  };
}
fs.fsyncSync = () => undefined;
syncBuiltinESMExports();
const withFault = (f, run) => {
  fault = f ? { count: 0, fired: false, ...f } : null;
  try {
    return { value: run(), fired: fault?.fired ?? false };
  } catch (error) {
    if (!fault?.fired) throw error;
    return { error, fired: true };
  } finally {
    fault = null;
  }
};

const setup = await import(await build(variant));
const before682 = await import(await build("baseline"));
const { parse: parseToml } = createRequire(new URL("../../../packages/agent-setup/package.json", import.meta.url))(
  "smol-toml",
);

const sha = (b) => createHash("sha256").update(b).digest("hex");
const canon = (v) =>
  Array.isArray(v)
    ? `[${v.map(canon)}]`
    : v && typeof v === "object"
      ? `{${Object.keys(v)
          .sort()
          .map((k) => JSON.stringify(k) + ":" + canon(v[k]))}}`
      : typeof v === "bigint"
        ? `${v}n`
        : JSON.stringify(v);
const isObject = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);

const root = fs.mkdtempSync(join(tmpdir(), `setup-units-${variant}-${seed}-`));
process.on("exit", () => real.rmSync(root, { recursive: true, force: true }));
const checkout = join(root, "checkout");
const SHIMS = ["a", "b"].map((d) => join(root, `runtime-${d}`, "work-intelligence-launcher"));
const SKILLS = [1, 2, 3].map((n) => `# Work Intelligence\n\nSkill ${n}.\n`);
const SKILL_HASHES = new Set(SKILLS.map(sha));
const appDatabase = join(checkout, "data", "work-intelligence.sqlite");
for (const f of [join(checkout, "apps/mcp/dist/launcher.js"), appDatabase]) {
  fs.mkdirSync(dirname(f), { recursive: true });
  fs.writeFileSync(f, "x");
}
const SERVER = "work-intelligence";
const UNITS = {
  codexSkill: ["skillAgents"],
  codexLegacySkill: ["skillCodex"],
  claudeSkill: ["skillClaude"],
  codex: ["codexToml", "codexHooks"],
  "claude-code": ["claudeJson", "claudeSettings"],
};
const unitOfId = (id) => (/Skill$/.test(id) ? id : id.startsWith("codex") ? "codex" : "claude-code");
const EVENTS = {
  codex: ["PostToolUse", "Stop", "UserPromptSubmit", "PreToolUse", "SessionStart"],
  "claude-code": ["Stop", "PreCompact", "PreToolUse", "SessionStart"],
};

const HOOK_ID = (agent, event) => `${agent === "codex" ? "codex" : "claude"}${event}Hook`;

class Violation extends Error {}
const must = (ok, rule, detail = "") => {
  if (!ok) throw new Violation(`${rule}${detail ? `: ${detail}` : ""}`);
};
const totals = {
  histories: 0,
  steps: 0,
  commits: 0,
  partial: 0,
  refused: 0,
  rolledBack: 0,
  crashes: 0,
  undone: 0,
  manual: 0,
  stale: 0,
  adopted: 0,
  removals: 0,
  partialRemovals: 0,
  skippedForGap: 0,
};
const violations = new Map();

function runHistory(number) {
  // mulberry32: every history can be replayed alone from (seed, number).
  let s = (seed * 1_000_003 + number * 7919) >>> 0;
  const rnd = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const chance = (p) => rnd() < p;
  const pick = (list) => list[Math.floor(rnd() * list.length)];
  const home = join(root, `h${number}`);
  const P = {
    skillAgents: join(home, ".agents/skills/work-intelligence/SKILL.md"),
    skillCodex: join(home, ".codex/skills/work-intelligence/SKILL.md"),
    skillClaude: join(home, ".claude/skills/work-intelligence/SKILL.md"),
    codexToml: join(home, ".codex/config.toml"),
    codexHooks: join(home, ".codex/hooks.json"),
    claudeJson: join(home, ".claude.json"),
    claudeSettings: join(home, ".claude/settings.json"),
    manifest: join(home, ".work-intelligence-agent-setup.json"),
  };
  const journal = setup.agentSetupJournalPath(home);
  const skillSource = join(home, "app-skill.md");
  fs.mkdirSync(home, { recursive: true });
  const log = [];
  let tokens = 0;
  const token = () => `USER-${(tokens += 1)}`;
  let shim = 0;
  let skill = 0;
  let otherCodexHome = false;
  const write = (path, text) => {
    fs.mkdirSync(dirname(path), { recursive: true });
    if (fs.lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) fs.unlinkSync(path);
    fs.writeFileSync(path, text);
  };
  const text = (path) => {
    try {
      return fs.readFileSync(path, "utf8");
    } catch {
      return null;
    }
  };
  write(skillSource, SKILLS[0]);

  // --- what is on disk, and what of it is the user's -----------------------------------------------------------------
  const snapshot = () => {
    const out = {};
    for (const [name, path] of Object.entries(P)) {
      const link = fs.lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink();
      out[name] = link ? `link:${fs.readlinkSync(path)}:${text(path)}` : text(path);
    }
    return out;
  };
  const json = (value) => {
    try {
      const v = JSON.parse(value);
      return isObject(v) ? v : undefined;
    } catch {
      return undefined;
    }
  };
  const toml = (value) => {
    try {
      return parseToml(value);
    } catch {
      return undefined;
    }
  };
  const records = (snap) => {
    const m = snap.manifest === null ? { components: [] } : json(snap.manifest);
    return m && Array.isArray(m.components) ? m.components : undefined;
  };
  const oursHook = (h) => isObject(h) && typeof h.command === "string" && h.command.includes("finalize-reminder");
  const isUsers = (v) => canon(v).includes("USER-");
  /** The user's part of one file, as strings that must be the same before and after setup's work. */
  function users(name, value, declared, adoptedHooks = new Set()) {
    if (value === null) return { fixed: [], server: [] };
    if (value.startsWith("link:")) return { fixed: [value], server: [] };
    if (name.startsWith("skill")) return { fixed: SKILL_HASHES.has(sha(value)) ? [] : [value], server: [] };
    if (name === "codexToml") {
      const config = toml(value);
      if (!config) return { fixed: [value], server: [] };
      const server = isObject(config.mcp_servers) ? config.mcp_servers[SERVER] : undefined;
      const inServer = server === undefined ? "" : canon(server);
      const lines = value.split("\n").filter((l) => l.includes("USER-"));
      const mine = (l) =>
        l
          .match(/USER-\d+/g)
          .some((t) => inServer.includes(JSON.stringify(t).slice(1, -1)) && new RegExp(`${t}(?!\\d)`).test(inServer));
      const rest = structuredClone(config);
      if (isObject(rest.mcp_servers)) {
        delete rest.mcp_servers[SERVER];
        if (!Object.keys(rest.mcp_servers).length) delete rest.mcp_servers;
      }
      return { fixed: [...lines.filter((l) => !mine(l)), canon(rest)], server: lines.filter(mine) };
    }
    const config = json(value);
    if (!config) return { fixed: [value], server: [] };
    const rest = structuredClone(config);
    const server = [];
    if (isObject(rest.mcpServers) && rest.mcpServers[SERVER] !== undefined) {
      const entry = rest.mcpServers[SERVER];
      delete rest.mcpServers[SERVER];
      if (isUsers(entry)) {
        const kept = structuredClone(entry);
        if (declared && isObject(kept)) {
          for (const key of ["command", "args", "cwd", "type"]) if (!isUsers(kept[key] ?? 0)) delete kept[key];
          if (isObject(kept.env)) delete kept.env.WORK_INTELLIGENCE_DB;
        }
        server.push(canon(kept));
      }
    }
    if (isObject(rest.mcpServers) && !Object.keys(rest.mcpServers).length) delete rest.mcpServers;
    if (isObject(rest.hooks)) {
      for (const [event, groups] of Object.entries(rest.hooks)) {
        if (!Array.isArray(groups)) continue;
        const left = groups.flatMap((g) => {
          if (!isObject(g) || !Array.isArray(g.hooks)) return [g];
          // Adopting a hook replaces its command and keeps what the user added to it.
          const hooks = g.hooks
            .filter((h) => (!oursHook(h) || isUsers(h)) && !adoptedHooks.has(canon(h)))
            .map((h) => (declared && oursHook(h) && !isUsers(h.command) ? { ...h, command: "setup's" } : h));
          return hooks.length ? [{ ...g, hooks }] : [];
        });
        if (left.length) rest.hooks[event] = left;
        else delete rest.hooks[event];
      }
      if (!Object.keys(rest.hooks).length) delete rest.hooks;
    }
    return { fixed: [canon(rest)], server };
  }
  function usersIntact(was, is, { mayDropServer = false, back = false, declared = false, rule }) {
    // As for a server: a hook the user let setup adopt goes as a whole on removal, while it is still what was adopted.
    const adoptedHooks = new Set(
      mayDropServer
        ? (records(was) ?? [])
            .filter((r) => r.adopted && r.kind === "json-array-item")
            .flatMap((r) => r.expected.hooks.map(canon))
        : [],
    );
    for (const name of Object.keys(P)) {
      if (name === "manifest" || was[name] === is[name]) continue;
      const a = users(name, was[name], declared, adoptedHooks);
      const b = users(name, is[name], declared, adoptedHooks);
      const empty = (l) => l.filter((x) => x !== "{}");
      must(
        canon(empty(a.fixed)) === canon(empty(b.fixed)),
        rule,
        `${name} lost or changed the user's content\n--- before\n${was[name]}\n--- after\n${is[name]}`,
      );
      if (canon(a.server) === canon(b.server)) continue;
      // The documented removal rule: a server whose command and args are still setup's goes as a whole.
      const gone = b.server.length === 0 && !hasServer(name, is[name]);
      // Going back can also return a server that a removal took out as a whole.
      const returned = back && !hasServer(name, was[name]);
      must(
        returned || ((mayDropServer || back) && gone && setupsServer(name, was, back)),
        rule,
        `${name}: keys the user added to the server\n${a.server}\n->\n${b.server}`,
      );
    }
  }
  const serverOf = (name, value) => {
    const c = name === "codexToml" ? toml(value ?? "") : json(value ?? "");
    const servers = name === "codexToml" ? c?.mcp_servers : c?.mcpServers;
    return isObject(servers) ? servers[SERVER] : undefined;
  };
  const hasServer = (name, value) => serverOf(name, value) !== undefined;
  function setupsServer(name, snap, byValue = false) {
    // While going back the record may be the older one, so the values themselves are compared.
    if (byValue) {
      const { command, args } = serverOf(name, snap[name]) ?? {};
      return (command === undefined || SHIMS.includes(command)) && (args === undefined || canon(args) === '["mcp"]');
    }
    const record = records(snap)?.find((r) => r.id === (name === "codexToml" ? "codexMcp" : "claudeMcp"));
    const server = serverOf(name, snap[name]);
    if (!record || !isObject(server)) return false;
    if (name === "claudeJson") return canon(server) === canon(record.expected);
    // A server with neither key (a url the user wrote after dropping setup's) has nothing of setup's in it.
    const keys = ["command", "args"].filter((k) => server[k] !== undefined);
    return keys.length > 0 && keys.every((k) => canon(server[k]) === canon(record.expected[k]));
  }
  const hookCommands = (value, event) => {
    const groups = json(value ?? "")?.hooks?.[event];
    return Array.isArray(groups)
      ? groups
          .flatMap((g) => (Array.isArray(g?.hooks) ? g.hooks : [g]))
          .filter(oursHook)
          .map((h) => h.command)
      : [];
  };

  function recordsSound(snap, rule) {
    const list = records(snap);
    if (!list) return;
    for (const r of list) {
      if (r.kind === "file") must(SKILL_HASHES.has(r.expected), rule, `record of ${r.id} is not a file setup wrote`);
      else if (!r.adopted)
        must(!isUsers(r.expected), rule, `record of ${r.id} claims the user's value ${canon(r.expected)}`);
    }
  }

  // --- the user ------------------------------------------------------------------------------------------------------
  const editJson = (name, change) => {
    const c = json(text(P[name]) ?? "{}");
    if (!c) return false;
    if (change(c) === false) return false;
    write(P[name], JSON.stringify(c, null, 2) + "\n");
    return true;
  };
  const checkoutScript = (file) => join(checkout, "apps/mcp/dist", file);
  const hookFile = () =>
    pick([
      ["codexHooks", "codex", "codex-finalize-reminder.js"],
      ["claudeSettings", "claude-code", "finalize-reminder.js"],
    ]);
  const brokenLine = /\n?USER-\d+ = = broken\n/;
  const EDITS = {
    skillChanged: () => {
      const p = P[pick(["skillAgents", "skillCodex", "skillClaude"])];
      write(p, (text(p) ?? SKILLS[0]) + `${token()}\n`);
    },
    skillBack: () => write(P[pick(["skillAgents", "skillCodex", "skillClaude"])], pick(SKILLS)),
    skillDeleted: () => fs.rmSync(P[pick(["skillAgents", "skillCodex", "skillClaude"])], { force: true }),
    skillLink: () => {
      const p = P[pick(["skillAgents", "skillCodex", "skillClaude"])];
      const target = join(home, `own-${token()}.md`);
      write(target, token());
      fs.mkdirSync(dirname(p), { recursive: true });
      fs.rmSync(p, { force: true });
      fs.symlinkSync(target, p);
    },
    tomlLine: () => write(P.codexToml, `# ${token()}\nmodel_${tokens} = "${token()}"\n` + (text(P.codexToml) ?? "")),
    tomlTable: () => write(P.codexToml, (text(P.codexToml) ?? "") + `\n[other_${tokens}]\nx = "${token()}"\n`),
    tomlCommand: () => {
      const t = text(P.codexToml);
      if (!t || !/^command = .*$/m.test(t)) return false;
      write(P.codexToml, t.replace(/^command = .*$/m, `command = "/opt/${token()}"`));
    },
    tomlServerKey: () => {
      const t = text(P.codexToml);
      if (!t?.includes(`[mcp_servers.${SERVER}]\n`)) return false;
      write(
        P.codexToml,
        t.replace(`[mcp_servers.${SERVER}]\n`, `[mcp_servers.${SERVER}]\nnote_${tokens} = "${token()}"\n`),
      );
    },
    tomlSelector: () => {
      const t = text(P.codexToml);
      if (!t?.includes(`[mcp_servers.${SERVER}]\n`) || t.includes("\nenv")) return false;
      write(
        P.codexToml,
        t.replace(
          `[mcp_servers.${SERVER}]\n`,
          `[mcp_servers.${SERVER}]\nenv = { WORK_INTELLIGENCE_HOME = "/x/${token()}" }\n`,
        ),
      );
    },
    tomlHand: () => {
      const t = text(P.codexToml) ?? "";
      if (t.includes(SERVER)) return false;
      const body = pick([
        `command = "/opt/${token()}"\nargs = ["mcp"]\n`,
        `command = "node"\nargs = [${JSON.stringify(checkoutScript("launcher.js"))}]\nenv = { EXTRA = "${token()}" }\n`,
        `command = ${JSON.stringify(SHIMS[shim])}\nargs = ["mcp"]\nnote = "${token()}"\n`,
        `url = "https://example.invalid/${token()}"\n`,
      ]);
      write(P.codexToml, `${t}\n[mcp_servers.${SERVER}]\n${body}`);
    },
    tomlDrop: () => {
      const t = text(P.codexToml);
      if (!t?.includes(`[mcp_servers.${SERVER}]`)) return false;
      write(P.codexToml, t.replace(/\[mcp_servers\.work-intelligence\]\n(?:[^[\n][^\n]*\n)*/, ""));
    },
    tomlBreak: () => {
      const t = text(P.codexToml) ?? "";
      write(P.codexToml, brokenLine.test(t) ? t.replace(brokenLine, "") : `${t}\n${token()} = = broken\n`);
    },
    tomlHooksOff: () => {
      const t = text(P.codexToml) ?? "";
      write(
        P.codexToml,
        t.includes("[features]") ? t.replace("[features]\nhooks = false\n", "") : `${t}\n[features]\nhooks = false\n`,
      );
    },
    claudeState: () => editJson("claudeJson", (c) => void (c.state = token())),
    claudeServerKey: () =>
      editJson("claudeJson", (c) =>
        isObject(c.mcpServers?.[SERVER]) ? void (c.mcpServers[SERVER].note = token()) : false,
      ),
    claudeCommand: () =>
      editJson("claudeJson", (c) =>
        isObject(c.mcpServers?.[SERVER]) ? void (c.mcpServers[SERVER].command = `/opt/${token()}`) : false,
      ),
    claudeDrop: () => editJson("claudeJson", (c) => (c.mcpServers?.[SERVER] ? delete c.mcpServers[SERVER] : false)),
    claudeHand: () =>
      editJson("claudeJson", (c) => {
        c.mcpServers ??= {};
        if (c.mcpServers[SERVER]) return false;
        c.mcpServers[SERVER] = pick([
          { command: "node", args: [checkoutScript("launcher.js")], env: { EXTRA: token() } },
          { command: SHIMS[shim], args: ["mcp"], note: token() },
          { type: "http", url: token() },
        ]);
      }),
    jsonBreak: () => {
      const p = P[pick(["claudeJson", "claudeSettings", "codexHooks"])];
      const t = text(p) ?? "{}\n";
      write(p, /USER-\d+ broken\n$/.test(t) ? t.replace(/USER-\d+ broken\n$/, "") : `${t}${token()} broken\n`);
    },
    hookUser: () => {
      const [name] = hookFile();
      return editJson(name, (c) => {
        c.hooks ??= {};
        if (!isObject(c.hooks)) return false;
        const list = (c.hooks[pick(["Stop", "SessionStart", "PreToolUse"])] ??= []);
        if (!Array.isArray(list)) return false;
        const hook = { type: "command", command: `echo ${token()}` };
        const group = list.find((g) => Array.isArray(g?.hooks));
        if (group && chance(0.4)) group.hooks.push(hook);
        else list.push({ hooks: [hook] });
      });
    },
    hookChanged: () => {
      const [name, agent] = hookFile();
      return editJson(name, (c) => {
        const group = c.hooks?.[pick(EVENTS[agent])]?.find?.((g) => g?.hooks?.some?.(oursHook));
        const hook = group?.hooks.find(oursHook);
        if (!hook) return false;
        hook.statusMessage = token();
      });
    },
    hookDropped: () => {
      const [name, agent] = hookFile();
      return editJson(name, (c) => {
        const event = pick(EVENTS[agent]);
        const list = c.hooks?.[event];
        if (!Array.isArray(list) || !list.some((g) => g?.hooks?.some?.(oursHook) && !isUsers(g))) return false;
        c.hooks[event] = list.filter((g) => !(g?.hooks?.some?.(oursHook) && !isUsers(g)));
      });
    },
    hookHand: () => {
      const [name, , script] = hookFile();
      return editJson(name, (c) => {
        c.hooks ??= {};
        if (!isObject(c.hooks)) return false;
        const list = (c.hooks.Stop ??= []);
        if (!Array.isArray(list) || list.some((g) => g?.hooks?.some?.(oursHook))) return false;
        const hook = { type: "command", command: `node '${checkoutScript(script)}'` };
        list.push({ hooks: chance(0.5) ? [hook] : [{ type: "command", command: `echo ${token()}` }, hook] });
      });
    },
    hooksShape: () =>
      editJson(pick(["claudeSettings", "codexHooks"]), (c) =>
        c.hooks === undefined ? void (c.hooks = token()) : typeof c.hooks === "string" ? delete c.hooks : false,
      ),
    recordBreak: () => {
      const t = text(P.manifest);
      if (t === null) return false;
      write(P.manifest, t.endsWith("broken\n") ? t.replace(/broken\n$/, "") : `${t}broken\n`);
    },
  };
  const NAMES = Object.keys(EDITS).flatMap((n) => (n === "recordBreak" ? [n] : [n, n]));
  const userEdit = () => {
    for (let tries = 0; tries < 6; tries += 1) {
      const name = pick(NAMES);
      if (EDITS[name]() !== false) return name;
    }
    return "nothing";
  };

  // --- setup ---------------------------------------------------------------------------------------------------------
  const optionsFor = (mode, choice) =>
    mode === "uninstall"
      ? { homeDirectory: home, repositoryRoot: home, platform: "linux", language: "en-US" }
      : {
          homeDirectory: home,
          repositoryRoot: checkout, // as the App: the checkout a hand-written entry points to
          platform: "linux",
          language: "en-US",
          target: { kind: "launcher", shimPath: SHIMS[shim], skillSourcePath: skillSource },
          appDatabasePath: appDatabase,
          ...(choice.agents ? { agents: choice.agents } : {}),
          ...(choice.adopt ? { adopt: { repositoryRoots: [checkout] } } : {}),
          ...(otherCodexHome ? { codexHomeDirectory: join(home, "other-codex") } : {}),
        };
  const location = { homeDirectory: home };
  let undoPoint = null; // what the disk held before the last committed setup, while nobody edited since

  /** Units as the plan reports them; for the code before #682, any conflict keeps all. */
  const unitsOf = (plan) =>
    plan.units ??
    Object.entries(UNITS).map(([id, names]) => ({
      id,
      conflicts: [],
      changed: plan.mutations.some((m) => names.some((n) => P[n] === m.path)),
    }));

  function comparePlans(plan, options, mode) {
    const old = before682.createAgentSetupPlan(options, mode);
    const all = [...plan.conflicts, ...unitsOf(plan).flatMap((u) => u.conflicts)];
    must(
      canon([...new Set(all)].sort()) === canon([...new Set(old.conflicts)].sort()),
      "same conflicts as before #682",
      `${all}\nvs\n${old.conflicts}`,
    );
    const after = new Map(old.mutations.map((m) => [m.path, m.afterFingerprint]));
    for (const m of plan.mutations)
      if (m.path !== P.manifest) must(after.get(m.path) === m.afterFingerprint, "same bytes as before #682", m.path);
    // The order of the record's entries follows the order of planning and means nothing.
    const essence = (p) =>
      canon(
        p.mutations
          .map((m) => [
            m.path,
            m.path === P.manifest && m.after
              ? canon(json(m.after.toString()).components.map(canon).sort())
              : m.afterFingerprint,
          ])
          .sort(),
      );
    if (!all.length)
      must(
        essence(plan) === essence(old),
        "same plan as before #682 without conflicts",
        `${essence(plan)}\n${essence(old)}`,
      );
  }

  function committedChecks(plan, options, mode, was, is, adopt) {
    const units = unitsOf(plan);
    const touched = new Set(["manifest"]);
    const recordOf = (snap, id) => canon((records(snap) ?? []).filter((r) => unitOfId(r.id) === id));
    for (const unit of units) {
      const names = UNITS[unit.id];
      const differs = names.filter((n) => was[n] !== is[n]);
      if (unit.conflicts.length) {
        must(!differs.length, "a kept unit is left byte for byte", `${unit.id} ${differs}`);
        must(recordOf(was, unit.id) === recordOf(is, unit.id), "a kept unit keeps its record", unit.id);
        must(!unit.changed, "a kept unit is not reported as written", unit.id);
      } else {
        must(
          unit.changed === differs.length > 0,
          "written is said exactly when files changed",
          `${unit.id} said ${unit.changed}, changed ${differs}`,
        );
        for (const n of differs) touched.add(n);
        if (mode === "install" && !/Skill$/.test(unit.id)) consistent(unit.id, is);
        if (mode === "install" && /Skill$/.test(unit.id))
          must(is[names[0]] === SKILLS[skill], "a written skill is the current one", unit.id);
        if (mode === "uninstall") must(recordOf(is, unit.id) === "[]", "a removed unit has no record left", unit.id);
      }
    }
    for (const n of Object.keys(P)) must(was[n] === is[n] || touched.has(n), "only written units' files change", n);
    for (const r of records(is) ?? []) {
      const known = (records(was) ?? []).some((x) => x.id === r.id);
      const names = UNITS[unitOfId(r.id)];
      must(known || names.some((n) => was[n] !== is[n]), "a new record needs a write", r.id);
    }
    if (mode === "uninstall") {
      const removed = new Set((records(was) ?? []).map((r) => r.id));
      for (const r of records(is) ?? []) removed.delete(r.id);
      if ([...removed].some((id) => id === "codexMcp"))
        must(!setupsServer("codexToml", { ...is, manifest: was.manifest }), "a removed registration is gone");
      for (const agent of ["codex", "claude-code"]) {
        const left = (records(is) ?? []).filter((r) => unitOfId(r.id) === agent).length;
        const had = (records(was) ?? []).filter((r) => unitOfId(r.id) === agent).length;
        must(
          left === 0 || left === had,
          "an Agent's registration and hooks are removed together",
          `${agent} ${had} -> ${left}`,
        );
      }
    }
    // Nothing is left half done: asking again finds nothing to write and the same units to keep.
    const again = setup.createAgentSetupPlan(options, mode);
    must(!again.mutations.length, "asking again writes nothing", again.mutations.map((m) => m.path).join());
    const kept = (p) =>
      canon(
        unitsOf(p)
          .filter((u) => u.conflicts.length)
          .map((u) => [u.id, u.conflicts]),
      );
    must(kept(again) === kept(plan), "asking again keeps the same units", `${kept(plan)} -> ${kept(again)}`);
    void adopt;
  }

  function consistent(agent, snap) {
    const name = agent === "codex" ? "codexToml" : "claudeJson";
    const server = serverOf(name, snap[name]);
    must(
      isObject(server) && server.command === SHIMS[shim],
      "registration and hooks of an Agent point to the same place",
      `${agent} registration ${canon(server)}`,
    );
    const config = agent === "codex" ? toml(snap.codexToml ?? "") : {};
    if (config?.features?.hooks === false) return;
    const file = agent === "codex" ? "codexHooks" : "claudeSettings";
    for (const event of EVENTS[agent]) {
      const commands = hookCommands(snap[file], event);
      must(
        commands.length > 0 && commands.every((c) => c.includes(SHIMS[shim])),
        "registration and hooks of an Agent point to the same place",
        `${agent} ${event} ${commands}`,
      );
    }
  }

  function recoverToEnd(was, items, clean) {
    // Recovery itself may be cut off; the next start runs it again.
    if (chance(0.3)) {
      const r = withFault({ at: 1 + Math.floor(rnd() * 25), crash: true }, () =>
        setup.recoverAgentSetupJournal(journal, location),
      );
      log.push(`  recovery${r.fired ? " cut off, again" : ""}`);
    }
    const edited = !clean;
    const atStart = snapshot();
    const done = setup.recoverAgentSetupJournal(journal, location);
    log.push(`  recovered: ${done.status}`);
    const is = snapshot();
    if (!edited) {
      const isAfter =
        items.length > 0 &&
        items.every((m) => (is[nameOf(m.path)] === null ? "absent" : sha(is[nameOf(m.path)])) === m.afterFingerprint);
      const isBefore = Object.keys(P).every((n) => was[n] === is[n]);
      must(done.status !== "needs-manual-repair", "recovery finishes when nobody edited");
      must(isBefore || isAfter, "after a crash the disk is wholly before or wholly after", canon(done));
    } else usersIntact(atStart, is, { back: true, declared: true, rule: "recovery keeps the user's content" });
    return is;
  }
  const nameOf = (path) => Object.keys(P).find((n) => P[n] === path);

  function existingGap(snap) {
    const list = records(snap) ?? [];
    const other = SHIMS[1 - shim];
    if (list.some((r) => r.adopted && canon(r.expected).includes(other))) return "G1";
    for (const [name, agent] of [
      ["codexHooks", "codex"],
      ["claudeSettings", "claude-code"],
    ]) {
      for (const event of EVENTS[agent]) {
        if (
          hookCommands(snap[name], event).some((c) => c.includes(other)) &&
          !list.some((r) => r.id === HOOK_ID(agent, event) && canon(r.expected).includes(other))
        )
          return "G2";
      }
    }
    if (otherCodexHome && list.length && json(snap.manifest).codexHomeDirectory === undefined) return "G3";
    return undefined;
  }

  function setupStep(mode) {
    const choice = {
      adopt: mode === "install" && chance(0.35),
      agents: chance(0.15) ? [pick(["codex", "claude-code"])] : undefined,
    };
    const options = optionsFor(mode, choice);
    const start = snapshot();
    const gap = mode === "install" && !WITH_GAPS ? existingGap(start) : undefined;
    if (gap) {
      totals.skippedForGap += 1;
      log.push(`install skipped: existing gap ${gap}`);
      return;
    }
    if (otherCodexHome && mode === "install") {
      // The record belongs to the other folders, so nothing may be written. Without a record it is another setup.
      if (records(start)?.length === 0) return;
      const refused = setup.createAgentSetupPlan(options, mode);
      const outcome = setup.applyAgentSetupTransaction(refused, { journalPath: journal }).outcome;
      must(
        outcome === "refused" && canon(start) === canon(snapshot()),
        "a record of other folders refuses the batch",
        outcome,
      );
      log.push("install with another CODEX_HOME: refused");
      return;
    }
    const plan = setup.createAgentSetupPlan(options, mode);
    must(canon(start) === canon(snapshot()), "a preview writes nothing");
    comparePlans(plan, options, mode);
    let edited;
    if (chance(0.2)) edited = userEdit();
    const was = snapshot();
    const changedNames = Object.keys(P).filter((n) => start[n] !== was[n]);
    log.push(
      `${mode} adopt=${choice.adopt} agents=${choice.agents ?? "all"} shim=${shim} skill=${skill}${edited ? ` (after the preview: ${edited})` : ""}`,
    );
    log.push(
      `  conflicts=${canon(plan.conflicts)} units=${canon(unitsOf(plan).map((u) => [u.id, u.changed, u.conflicts]))}`,
    );
    if (setup.isPlanCurrent && !setup.isPlanCurrent(plan, options)) {
      totals.stale += 1;
      log.push("  refused: changed since the preview");
      must(canon(was) === canon(snapshot()), "a refused batch writes nothing");
      return;
    }
    const roll = rnd();
    const f =
      roll < 0.22
        ? { at: 1 + Math.floor(rnd() * 75), crash: true }
        : roll < 0.3
          ? { at: 1 + Math.floor(rnd() * 75), crash: false }
          : null;
    let midEdit;
    const beforeWrite =
      !f && chance(0.08)
        ? (m, index) => {
            if (midEdit || index === 0 || !chance(0.6)) return;
            midEdit = snapshot();
            midEdit.edit = userEdit();
            midEdit.now = snapshot();
          }
        : undefined;
    const run = withFault(f, () =>
      setup.applyAgentSetupTransaction(plan, { journalPath: journal, ...(beforeWrite ? { beforeWrite } : {}) }),
    );
    if (run.fired && f.crash) {
      totals.crashes += 1;
      log.push(`  process died at change ${f.at}`);
      let clean = true;
      if (chance(0.25)) {
        clean = false;
        log.push(`  before the next start the user: ${userEdit()}`);
      }
      // The next start of the App recovers first.
      recoverToEnd(was, plan.mutations, clean);
      undoPoint = null;
      return;
    }
    const result = run.value;
    log.push(`  ${result.outcome} ${result.code ?? ""}${midEdit ? ` (while writing: ${midEdit.edit})` : ""}`);
    const is = snapshot();
    if (plan.conflicts.length) must(result.outcome === "refused", "a batch conflict refuses the batch");
    if (result.outcome === "refused") {
      totals.refused += 1;
      must(canon(was) === canon(is), "a refused batch writes nothing");
      return;
    }
    if (result.outcome === "committed") {
      totals.commits += 1;
      if (choice.adopt && plan.adopted?.length) totals.adopted += 1;
      if (mode === "uninstall") totals.removals += 1;
      const kept = unitsOf(plan).some((u) => u.conflicts.length);
      if (kept && plan.mutations.length) mode === "uninstall" ? (totals.partialRemovals += 1) : (totals.partial += 1);
      must(
        !plan.mutations.some((m) => changedNames.includes(nameOf(m.path))),
        "a file changed after the preview refuses the batch",
        changedNames.join(),
      );
      if (!midEdit) {
        usersIntact(was, is, {
          mayDropServer: mode === "uninstall",
          declared: choice.adopt,
          rule: "setup keeps the user's content",
        });
        committedChecks(plan, options, mode, was, is, choice.adopt);
      }
      if (plan.mutations.length) undoPoint = midEdit ? null : { was, is };
      return;
    }
    totals.rolledBack += 1;
    if (!midEdit) must(canon(was) === canon(is), "a rolled back batch leaves everything as before", result.outcome);
    else {
      const { edit, now, ...stateThen } = midEdit;
      void edit;
      for (const n of Object.keys(P))
        if (stateThen[n] !== now[n])
          usersIntact({ ...is, [n]: now[n] }, is, {
            back: true,
            declared: true,
            rule: "rolling back keeps the user's edit",
          });
      undoPoint = null;
    }
  }

  function undoStep() {
    const was = snapshot();
    const journalState = setup.readAgentSetupJournal(journal);
    const point = undoPoint;
    const clean = point !== null && canon(point.is) === canon(was);
    const f = chance(0.25) ? { at: 1 + Math.floor(rnd() * 40), crash: true } : null;
    const run = withFault(f, () => setup.undoAgentSetupOperation(journal, location));
    log.push(`undo${run.fired ? " (process died)" : ` ${run.value.status}`}`);
    undoPoint = null;
    if (run.fired) {
      totals.crashes += 1;
      const done = setup.recoverAgentSetupJournal(journal, location);
      const is = snapshot();
      log.push(`  recovered: ${done.status}`);
      if (clean)
        must(
          canon(is) === canon(point.was) || canon(is) === canon(point.is),
          "an undo cut off ends wholly before or wholly after",
          done.status,
        );
      usersIntact(was, is, { back: true, declared: true, rule: "undo keeps the user's content" });
      return;
    }
    const is = snapshot();
    if (run.value.status === "undone") totals.undone += 1;
    if (run.value.status === "needs-manual-repair") totals.manual += 1;
    if (clean && journalState.status === "found" && journalState.journal.state === "committed") {
      must(
        run.value.status === "undone" && canon(is) === canon(point.was),
        "undo returns every byte when nobody edited",
        run.value.status,
      );
    } else usersIntact(was, is, { back: true, declared: true, rule: "undo keeps the user's content" });
  }

  try {
    for (let step = 0; step < STEPS; step += 1) {
      totals.steps += 1;
      const r = rnd();
      if (r < 0.42) {
        log.push(`user: ${userEdit()}`);
      } else if (r < 0.74) setupStep("install");
      else if (r < 0.83) setupStep("uninstall");
      else if (r < 0.92) undoStep();
      else if (r < 0.96) {
        skill = Math.floor(rnd() * SKILLS.length);
        write(skillSource, SKILLS[skill]);
        log.push(`App update: skill ${skill}`);
      } else if (r < 0.985) {
        shim = 1 - shim;
        log.push(`App moved: shim ${shim}`);
      } else {
        otherCodexHome = !otherCodexHome;
        log.push(`CODEX_HOME other=${otherCodexHome}`);
      }
      recordsSound(snapshot(), "a record only claims what setup wrote");
    }
  } catch (error) {
    const rule =
      error instanceof Violation ? error.message.split(":")[0] : `crash of the model or the code: ${error.message}`;
    const entry = violations.get(rule) ?? {
      count: 0,
      first: number,
      log: [...log],
      detail: error instanceof Violation ? error.message : error.stack,
    };
    entry.count += 1;
    // Keep the shortest history as the example.
    if (log.length < entry.log.length) Object.assign(entry, { first: number, log: [...log], detail: error.message });
    violations.set(rule, entry);
  } finally {
    real.rmSync(home, { recursive: true, force: true });
  }
}

const from = Number(args.only ?? args.from ?? 0);
const to = args.only === undefined ? from + histories : from + 1;
for (let number = from; number < to; number += 1) {
  runHistory(number);
  totals.histories += 1;
  if ([...violations.values()].reduce((n, v) => n + v.count, 0) >= stopAt) break;
}
console.log(
  JSON.stringify({
    variant,
    seed,
    ...totals,
    violations: [...violations].map(([rule, v]) => ({ rule, count: v.count, history: v.first })),
  }),
);
if (args.show !== "0") {
  for (const [rule, v] of violations)
    console.log(`\n### ${rule} (${v.count}x, history ${v.first})\n${v.log.join("\n")}\n=> ${v.detail}`);
}
process.exitCode = violations.size ? 1 : 0;
