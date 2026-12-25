/**
 * What one apply or removal must leave behind, worked out from the files and the install record alone. Nothing here
 * comes from the package under test: commands are spelled out again, so a wrong one there cannot agree with itself.
 */
export type Json = Record<string, unknown>;

export type Agent = "claude" | "codex";
export type Place = { kind: "app"; at: string } | { kind: "cli"; at: string };
export type System = "linux" | "win32";

export interface RecordEntry {
  id: string;
  kind: string;
  expected: unknown;
  adopted?: true;
}

export interface World {
  claudeJson: Json;
  claudeSettings: Json;
  codexHooks: Json;
  /** `command` and `args` of the Codex server; undefined without one. */
  codexServer: Json | undefined;
  record: RecordEntry[];
}

export interface Run {
  place: Place;
  system: System;
  /** The repository the run is made from. */
  repository: string;
  /** The App's database, when the run knows it. */
  database?: string;
}

export interface Verdict {
  world: World;
  kept: Agent[];
}

type Step = "write" | "keep" | "conflict";
type Event = readonly [id: string, event: string, matcher?: string];

const ACTIONS: Record<Agent, string> = { claude: "claude-finalize-reminder", codex: "codex-finalize-reminder" };
const SCRIPTS: Record<Agent, string> = { claude: "finalize-reminder.js", codex: "codex-finalize-reminder.js" };
const HEAD = "${PPID+true}\n${PPID+exit}\n& ";
const TAIL = "; if (-not $?) { if ($LASTEXITCODE) { exit $LASTEXITCODE }; exit 1 }";
const CODEX_POST = "^(apply_patch|.*(work_finalize_session|work_write_idempotent))$";
const SERVER_FIELDS = ["command", "args"];
const HOOK_FIELDS = ["command", "shell"];

export const EVENTS: Record<Agent, readonly Event[]> = {
  claude: [
    ["claudeStopHook", "Stop"],
    ["claudePreCompactHook", "PreCompact"],
    ["claudePreToolUseHook", "PreToolUse", "^mcp__.*(work_finalize_session|work_write_idempotent)$"],
    ["claudeSessionStartHook", "SessionStart", "compact"],
  ],
  codex: [
    ["codexPostToolUseHook", "PostToolUse", CODEX_POST],
    ["codexStopHook", "Stop"],
    ["codexUserPromptSubmitHook", "UserPromptSubmit"],
    ["codexPreToolUseHook", "PreToolUse", "^.*(work_finalize_session|work_write_idempotent)$"],
    ["codexSessionStartHook", "SessionStart", "compact"],
  ],
};

export function same(left: unknown, right: unknown): boolean {
  if (Array.isArray(left) && Array.isArray(right)) {
    return left.length === right.length && left.every((item, index) => same(item, right[index]));
  }
  if (isObject(left) && isObject(right)) {
    const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
    return [...keys].every((key) => same(left[key], right[key]));
  }
  return left === right;
}

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const collapse = (value: string): string => value.replaceAll(/(?<!^)\/{2,}/g, "/");

export function launcherPath(at: string, system: System): string {
  return system === "win32"
    ? `C:\\apps\\${at}\\bin\\work-intelligence-launcher.cmd`
    : `/opt/${at}/bin/work-intelligence-launcher`;
}

export function serverFor(place: Place, system: System): Json {
  return place.kind === "app"
    ? { command: launcherPath(place.at, system), args: ["mcp"] }
    : { command: "node", args: [`${place.at}/apps/mcp/dist/launcher.js`] };
}

/** `old` is the Windows form before the PowerShell one. */
export function hookFor(place: Place, agent: Agent, system: System, old = false): Json {
  if (place.kind === "cli") {
    const script = `${place.at}/apps/mcp/dist/${SCRIPTS[agent]}`;
    return { type: "command", command: system === "win32" ? `node "${script}"` : `node '${script}'` };
  }
  // The App's PowerShell form quotes with single quotes; cmd.exe and the old form with double quotes.
  const quote = system === "win32" && (agent === "codex" || old) ? '"' : "'";
  const call = `${quote}${launcherPath(place.at, system)}${quote} ${ACTIONS[agent]}`;
  return system === "win32" && agent === "claude" && !old
    ? { type: "command", shell: "powershell", command: `${HEAD}${call}${TAIL}` }
    : { type: "command", command: call };
}

interface Reminder {
  kind: Place["kind"];
  /** The launcher, or the checkout whose script it runs. */
  from: string;
  /** A single call with nothing around it. */
  bare: boolean;
  called: boolean;
  /** `&` written by hand. */
  ampersand: boolean;
}

/** Where a hook runs this Agent's reminder from, however it is wrapped, or undefined when it does not. */
export function reminderOf(hook: Json, agent: Agent): Reminder | undefined {
  const command = String(hook.command);
  const args = (hook.args ?? []) as string[];
  const called = command.startsWith(HEAD) && command.endsWith(TAIL);
  const body = called ? command.slice(HEAD.length, -TAIL.length) : command;
  const ampersand = body.startsWith("& ");
  const call = collapse(ampersand ? body.slice(2) : body);
  const text = collapse([command, ...args].join(" "));
  const launcher = /(\/opt\/\w+\/bin\/|C:\\apps\\\w+\\bin\\)work-intelligence-launcher(\.cmd)?/.exec(text)?.[0];
  if (launcher && new RegExp(`(?<![\\w-])${ACTIONS[agent]}(?![\\w-])`).test(text)) {
    const forms = [`'${launcher}'`, `"${launcher}"`, launcher].map((path) => `${path} ${ACTIONS[agent]}`);
    return { kind: "app", from: launcher, bare: !hook.args && forms.includes(call), called, ampersand };
  }
  const script = new RegExp(`([^'"\\s]+)/apps/mcp/dist/${SCRIPTS[agent].replace(".", "\\.")}`).exec(text);
  if (!script) return undefined;
  const from = script[1]!;
  const path = `${from}/apps/mcp/dist/${SCRIPTS[agent]}`;
  const bare = !hook.args && [`'${path}'`, `"${path}"`, path].some((item) => call === `node ${item}`);
  return { kind: "cli", from, bare, called, ampersand };
}

function targetOf(run: Run): string {
  return run.place.kind === "app" ? launcherPath(run.place.at, run.system) : run.place.at;
}

/** At this run's target, the broad sense: what may not get a second reminder beside it, or be left by a removal. */
function isHere(hook: Json, agent: Agent, run: Run): boolean {
  const found = reminderOf(hook, agent);
  if (!found) return false;
  if (found.kind === run.place.kind && found.from === targetOf(run)) return true;
  // The repository's own script counts beside the App's launcher, and the App's bare call beside a script.
  return run.place.kind === "app" ? found.kind === "cli" && found.from === run.repository : found.bare;
}

/** What the record may follow: what setup writes for this target, up to quoting and doubled slashes. */
function writtenForm(hook: Json, agent: Agent, run: Run): boolean {
  const wanted = hookFor(run.place, agent, run.system);
  const spelled = (value: Json): string => collapse(String(value.command)).replaceAll(/['"]/g, "");
  return hook.args === undefined && hook.shell === wanted.shell && spelled(hook) === spelled(wanted);
}

/** Whether the host runs this hook as the target's reminder as written, so setup keeps it. */
function startsTarget(hook: Json, agent: Agent, run: Run): boolean {
  const found = reminderOf(hook, agent);
  if (!found || found.kind !== run.place.kind || found.from !== targetOf(run)) return false;
  if (found.kind === "cli") return /^node (['"]?)[^'"\s]+\1(\s|$)/.test(String(hook.command));
  // An unquoted drive path reads as escapes to the check that keeps a hand-written hook.
  if (!found.bare || found.ampersand || (run.system === "win32" && !/['"]/.test(String(hook.command)))) return false;
  return run.system === "win32" && agent === "claude" ? found.called && hook.shell === "powershell" : !found.called;
}

/** Whether a matcher of these histories selects what the event's reminder has to see. */
function selectsAll(matcher: unknown, agent: Agent, event: string): boolean {
  const server = agent === "claude" ? "work-intelligence" : "work_intelligence";
  const write = `mcp__${server}__work_write_idempotent`;
  const needed: Record<string, string[]> = {
    PreToolUse: [write],
    PostToolUse: ["apply_patch", write],
    SessionStart: ["compact"],
  };
  return (needed[event] ?? []).every(
    (name) => matcher === undefined || matcher === ".*" || (typeof matcher === "string" && matches(matcher, name)),
  );
}

/** The histories write no other kinds of matcher than a plain name and the product's own expressions. */
function matches(matcher: string, name: string): boolean {
  return /^\w+$/.test(matcher) ? matcher === name : new RegExp(matcher).test(name);
}

function hooksIn(group: Json): Json[] {
  return Array.isArray(group.hooks) ? (group.hooks as Json[]) : [group];
}

export function groupsOf(root: Json, event: string): Json[] | undefined {
  return (isObject(root.hooks) ? root.hooks[event] : undefined) as Json[] | undefined;
}

export function hooksOf(root: Json, event: string): Json[] {
  return (groupsOf(root, event) ?? []).flatMap(hooksIn);
}

const pick = (value: Json, fields: readonly string[]): unknown[] => fields.map((field) => value[field]);

function overlay(value: Json, from: Json, fields: readonly string[]): void {
  for (const field of fields) {
    if (from[field] === undefined) delete value[field];
    else value[field] = structuredClone(from[field]);
  }
}

function put(record: RecordEntry[], entry: RecordEntry): void {
  const index = record.findIndex((item) => item.id === entry.id);
  if (index < 0) record.push(entry);
  else record[index] = entry;
}

function drop(record: RecordEntry[], id: string): void {
  const index = record.findIndex((item) => item.id === id);
  if (index >= 0) record.splice(index, 1);
}

/** A checkout's own launcher script, with whatever the user put after it: kept, and recorded only when bare. */
function runsScript(server: Json, run: Run): boolean {
  if (serverAt(server, run)) return true;
  const wanted = serverFor(run.place, run.system);
  const [script] = (server.args ?? []) as string[];
  return run.place.kind === "cli" && server.command === "node" && script === (wanted.args as string[])[0];
}

function serverAt(server: Json, run: Run): boolean {
  const wanted = serverFor(run.place, run.system);
  return collapse(String(server.command)) === wanted.command && same(server.args, wanted.args);
}

const wroteHook = (entry: RecordEntry): Json => {
  const expected = entry.expected as Json;
  return Array.isArray(expected.hooks) ? (expected.hooks as Json[])[0]! : expected;
};

function applyClaudeServer(world: World, run: Run): Step {
  const pointer = serverFor(run.place, run.system);
  const wanted = { type: "stdio", ...pointer };
  const servers = (world.claudeJson.mcpServers ??= {}) as Json;
  const now = servers["work-intelligence"] as Json | undefined;
  const mine = world.record.find((entry) => entry.id === "claudeMcp");
  const own = { id: "claudeMcp", kind: "json-property" };
  if (!now) {
    servers["work-intelligence"] = wanted;
    put(world.record, { ...own, expected: wanted });
    return "write";
  }
  if (mine?.adopted) {
    const wrote = mine.expected as Json;
    let step: Step = "keep";
    if (same(pick(now, SERVER_FIELDS), pick(wrote, SERVER_FIELDS))) {
      if (!serverAt(now, run)) {
        overlay(now, pointer, SERVER_FIELDS);
        overlay(wrote, pointer, SERVER_FIELDS);
        step = "write";
      }
    } else if (serverAt(now, run)) overlay(wrote, now, SERVER_FIELDS);
    else if (!runsScript(now, run)) return "conflict";
    const env = now.env as Json | undefined;
    if (run.database === undefined || env?.WORK_INTELLIGENCE_DB === undefined) return step;
    if (env.WORK_INTELLIGENCE_DB !== run.database) return "conflict";
    for (const value of [now, wrote]) {
      const own = value.env as Json | undefined;
      if (!own) continue;
      delete own.WORK_INTELLIGENCE_DB;
      if (Object.keys(own).length === 0) delete value.env;
    }
    return "write";
  }
  if (same(now, wanted)) {
    if (mine) mine.expected = wanted;
    return "keep";
  }
  if (mine && same(now, mine.expected)) {
    servers["work-intelligence"] = wanted;
    mine.expected = wanted;
    return "write";
  }
  return runsScript(now, run) ? "keep" : "conflict";
}

/** For what setup wrote whole: the user changed the hook when only its command may differ. */
function looksLike(group: Json, wrote: Json): boolean {
  const { hooks, ...rest } = wrote;
  if (!Array.isArray(hooks)) return false;
  if (!Array.isArray(group.hooks) || !Object.keys(rest).every((key) => same(group[key], rest[key]))) return false;
  const [hook] = hooks as Json[];
  return (group.hooks as Json[]).some((candidate) =>
    Object.keys(hook!).every((key) => (key === "command" ? key in candidate : same(candidate[key], hook![key]))),
  );
}

function applyHook(world: World, root: Json, agent: Agent, [id, event, matcher]: Event, run: Run): Step {
  const hook = hookFor(run.place, agent, run.system);
  const wanted: Json = { ...(matcher ? { matcher } : {}), hooks: [hook] };
  const hooks = (root.hooks ??= {}) as Json;
  const groups = (hooks[event] ??= []) as Json[];
  const mine = world.record.find((entry) => entry.id === id);

  if (mine?.adopted) {
    const wrote = wroteHook(mine);
    const all = hooksOf(root, event);
    const ours = all.filter((item) => same(pick(item, HOOK_FIELDS), pick(wrote, HOOK_FIELDS)));
    const here = all.filter((item) => isHere(item, agent, run));
    const away = ours.filter((item) => !here.includes(item));
    if (ours.length === 0) {
      if (here.length === 1 && writtenForm(here[0]!, agent, run)) {
        overlay(wrote, here[0]!, HOOK_FIELDS);
        return "keep";
      }
    } else if (away.length === 0) return "keep";
    else if (away.length === 1 && here.length === 0) {
      overlay(away[0]!, hook, HOOK_FIELDS);
      overlay(wrote, hook, HOOK_FIELDS);
      return "write";
    } else return "conflict";
  }
  if (groups.some((group) => same(group, wanted))) {
    if (mine) mine.expected = wanted;
    return "keep";
  }
  const whole = mine ? groups.findIndex((group) => same(group, mine.expected)) : -1;
  if (whole >= 0) {
    groups[whole] = wanted;
    put(world.record, { id, kind: "json-array-item", expected: wanted });
    return "write";
  }
  if (mine && groups.some((group) => looksLike(group, mine.expected as Json))) return "conflict";
  const inPlace = (group: Json): boolean =>
    selectsAll(group.matcher, agent, event) && hooksIn(group).some((item) => startsTarget(item, agent, run));
  if (groups.some(inPlace)) return "keep";
  const reminders = groups.filter((group) => hooksIn(group).some((item) => reminderOf(item, agent) !== undefined));
  if (reminders.length > 0) return "conflict";
  groups.push(wanted);
  put(world.record, { id, kind: "json-array-item", expected: wanted });
  return "write";
}

function applyCodexServer(world: World, run: Run): Step {
  const wanted = serverFor(run.place, run.system);
  const now = world.codexServer;
  const mine = world.record.find((entry) => entry.id === "codexMcp");
  const own = { id: "codexMcp", kind: "toml-keys", ...(mine?.adopted ? { adopted: true as const } : {}) };
  if (now && serverAt(now, run) && mine?.adopted) {
    mine.expected = structuredClone(now);
    return "keep";
  }
  if (now && !same(now, wanted) && !(mine && same(now, mine.expected))) {
    if (!mine && serverAt(now, run)) return "keep";
    const recorded = mine?.expected as Json | undefined;
    const changed = SERVER_FIELDS.some(
      (field) => !same(now[field], wanted[field]) && !same(now[field], recorded?.[field]),
    );
    if (changed) return "conflict";
  }
  if (now && !mine) return "keep";
  put(world.record, { ...own, expected: wanted });
  if (now && same(now, wanted)) return "keep";
  world.codexServer = wanted;
  return "write";
}

function perAgent(before: World, step: (draft: World, root: Json, agent: Agent) => Step[]): Verdict {
  let world = structuredClone(before);
  const kept: Agent[] = [];
  for (const agent of ["codex", "claude"] as const) {
    const draft = structuredClone(world);
    const root = agent === "claude" ? draft.claudeSettings : draft.codexHooks;
    if (step(draft, root, agent).includes("conflict")) kept.push(agent);
    else world = draft;
  }
  return { world, kept };
}

export function applied(before: World, run: Run): Verdict {
  return perAgent(before, (draft, root, agent) => [
    agent === "claude" ? applyClaudeServer(draft, run) : applyCodexServer(draft, run),
    ...EVENTS[agent].map((event) => applyHook(draft, root, agent, event, run)),
  ]);
}

function removeServer(world: World, agent: Agent): Step {
  const id = agent === "claude" ? "claudeMcp" : "codexMcp";
  const mine = world.record.find((entry) => entry.id === id);
  if (!mine) return "keep";
  const servers = world.claudeJson.mcpServers as Json | undefined;
  const now = agent === "claude" ? (servers?.["work-intelligence"] as Json | undefined) : world.codexServer;
  if (now && !same(now, mine.expected)) return "conflict";
  if (agent === "codex") world.codexServer = undefined;
  else if (now) delete servers!["work-intelligence"];
  drop(world.record, id);
  return "write";
}

function removeHook(world: World, root: Json, agent: Agent, [id, event]: Event): Step {
  const mine = world.record.find((entry) => entry.id === id);
  if (!mine) return "keep";
  const groups = groupsOf(root, event) ?? [];
  const expected = mine.expected as Json;
  const whole = groups.findIndex((group) => same(group, expected));
  if (whole >= 0) groups.splice(whole, 1);
  else {
    const { hooks: _hooks, ...rest } = expected;
    const owner = mine.adopted
      ? groups.find((group) => {
          const { hooks, ...others } = group;
          return (
            Array.isArray(hooks) && same(others, rest) && hooks.some((item: unknown) => same(item, wroteHook(mine)))
          );
        })
      : undefined;
    if (owner) {
      const hooks = owner.hooks as Json[];
      hooks.splice(
        hooks.findIndex((item) => same(item, wroteHook(mine))),
        1,
      );
      if (!hooks.length && Object.keys(owner).every((key) => key === "matcher" || key === "hooks")) {
        groups.splice(groups.indexOf(owner), 1);
      }
    } else {
      const recorded = reminderOf(wroteHook(mine), agent);
      const runsRecorded = (item: Json): boolean => {
        const found = reminderOf(item, agent);
        return !!found && found.kind === recorded?.kind && found.from === recorded.from;
      };
      const blocked = groups.some((group) => looksLike(group, expected) || hooksIn(group).some(runsRecorded));
      if (blocked) return "conflict";
    }
  }
  drop(world.record, id);
  return "write";
}

export function removed(before: World): Verdict {
  return perAgent(before, (draft, root, agent) => [
    removeServer(draft, agent),
    ...EVENTS[agent].map((event) => removeHook(draft, root, agent, event)),
  ]);
}
