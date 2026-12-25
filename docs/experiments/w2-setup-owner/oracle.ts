/**
 * What one apply must leave behind, worked out from the files and the install record alone. Nothing here comes from the
 * package under test: the commands are spelled out again, so a wrong command there cannot agree with itself.
 */
import type { Json } from "./home.js";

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

export interface Verdict {
  world: World;
  kept: Agent[];
}

type Step = "write" | "keep" | "conflict";

const ACTIONS: Record<Agent, string> = { claude: "claude-finalize-reminder", codex: "codex-finalize-reminder" };
const SCRIPTS: Record<Agent, string> = { claude: "finalize-reminder.js", codex: "codex-finalize-reminder.js" };
const HEAD = "${PPID+true}\n${PPID+exit}\n& ";
const TAIL = "; if (-not $?) { if ($LASTEXITCODE) { exit $LASTEXITCODE }; exit 1 }";
const CODEX_POST = "^(apply_patch|.*(work_finalize_session|work_write_idempotent))$";

export const EVENTS: Record<Agent, readonly (readonly [id: string, event: string, matcher?: string])[]> = {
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
  const quote = system === "win32" ? '"' : "'";
  const call = `${quote}${launcherPath(place.at, system)}${quote} ${ACTIONS[agent]}`;
  return system === "win32" && agent === "claude" && !old
    ? { type: "command", shell: "powershell", command: `${HEAD}${call}${TAIL}` }
    : { type: "command", command: call };
}

/** Where a hook runs this Agent's reminder from, or undefined when it is not one. */
export function reminderPlace(hook: Json, agent: Agent): string | undefined {
  const command = String(hook.command);
  const body = command.startsWith(HEAD) ? command.slice(HEAD.length, -TAIL.length) : command;
  const launcher = /^(['"])(.+work-intelligence-launcher(?:\.cmd)?)\1 (\S+)$/.exec(body);
  if (launcher) return launcher[3] === ACTIONS[agent] ? `app ${launcher[2]}` : undefined;
  const script = /^node (['"]?)(.+)\/apps\/mcp\/dist\/([\w-]+\.js)\1$/.exec(body);
  return script && script[3] === SCRIPTS[agent] ? `cli ${script[2]}` : undefined;
}

export function hooksOf(root: Json, event: string): Json[] {
  const groups = (isObject(root.hooks) ? root.hooks[event] : undefined) as Json[] | undefined;
  return (groups ?? []).flatMap((group) => (Array.isArray(group.hooks) ? (group.hooks as Json[]) : [group]));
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

const SERVER_FIELDS = ["command", "args"];
const HOOK_FIELDS = ["command", "shell"];

function applyClaudeServer(world: World, place: Place, system: System): Step {
  const pointer = serverFor(place, system);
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
  const isAt = same(pick(now, SERVER_FIELDS), pick(pointer, SERVER_FIELDS));
  if (mine?.adopted) {
    const wrote = mine.expected as Json;
    if (isAt || same(pick(now, SERVER_FIELDS), pick(wrote, SERVER_FIELDS))) {
      overlay(now, pointer, SERVER_FIELDS);
      overlay(wrote, pointer, SERVER_FIELDS);
      return isAt ? "keep" : "write";
    }
    return "conflict";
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
  return isAt ? "keep" : "conflict";
}

/** The rule from before, for what setup wrote whole: the user changed the hook when only its command may differ. */
function looksLike(group: Json, wrote: Json): boolean {
  const { hooks, ...rest } = wrote;
  if (!Array.isArray(hooks)) {
    return Object.keys(wrote).every((key) => (key === "command" ? key in group : same(group[key], wrote[key])));
  }
  if (!Array.isArray(group.hooks) || !Object.keys(rest).every((key) => same(group[key], rest[key]))) return false;
  const [hook] = hooks as Json[];
  return (group.hooks as Json[]).some((candidate) =>
    Object.keys(hook!).every((key) => (key === "command" ? key in candidate : same(candidate[key], hook![key]))),
  );
}

function applyHook(
  world: World,
  root: Json,
  agent: Agent,
  [id, event, matcher]: readonly [string, string, string?],
  place: Place,
  system: System,
): Step {
  const hook = hookFor(place, agent, system);
  const wanted: Json = { ...(matcher ? { matcher } : {}), hooks: [hook] };
  const hooks = (root.hooks ??= {}) as Json;
  const groups = (hooks[event] ??= []) as Json[];
  const mine = world.record.find((entry) => entry.id === id);
  const here = reminderPlace(hook, agent);
  const all = hooksOf(root, event);

  if (mine?.adopted) {
    const expected = mine.expected as Json;
    const wrote = Array.isArray(expected.hooks) ? (expected.hooks as Json[])[0]! : expected;
    const recorded = all.filter((item) => same(pick(item, HOOK_FIELDS), pick(wrote, HOOK_FIELDS)));
    const away = recorded.filter((item) => reminderPlace(item, agent) !== here);
    const there = all.filter((item) => reminderPlace(item, agent) === here);
    if (away.length === 1 && there.length === 0) {
      overlay(away[0]!, hook, HOOK_FIELDS);
      overlay(wrote, hook, HOOK_FIELDS);
      return "write";
    }
    if (away.length > 0) return "conflict";
    if (recorded.length > 0) return "keep";
    if (there.some((item) => same(pick(item, HOOK_FIELDS), pick(hook, HOOK_FIELDS)))) {
      overlay(wrote, hook, HOOK_FIELDS);
      return "keep";
    }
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
    (matcher === undefined || group.matcher === matcher) &&
    ((group.hooks as Json[] | undefined) ?? [group]).some(
      (item) => reminderPlace(item, agent) === here && same(item.shell, hook.shell) && same(item.command, hook.command),
    );
  if (groups.some(inPlace)) return "keep";
  const reminders = groups.filter(
    (group) =>
      (event !== "PostToolUse" || group.matcher === matcher) &&
      ((group.hooks as Json[] | undefined) ?? [group]).some((item) => reminderPlace(item, agent) !== undefined),
  );
  if (reminders.length > 0) return "conflict";
  groups.push(wanted);
  put(world.record, { id, kind: "json-array-item", expected: wanted });
  return "write";
}

function applyCodexServer(world: World, place: Place, system: System): Step {
  const wanted = serverFor(place, system);
  const now = world.codexServer;
  const mine = world.record.find((entry) => entry.id === "codexMcp");
  const own = { id: "codexMcp", kind: "toml-keys", expected: wanted, ...(mine?.adopted ? { adopted: true as const } : {}) };
  if (now && !same(now, wanted) && !(mine && same(now, mine.expected))) {
    const changed = SERVER_FIELDS.some(
      (field) => !same(now[field], wanted[field]) && !same(now[field], (mine?.expected as Json | undefined)?.[field]),
    );
    if (changed) return "conflict";
  }
  if (now && !mine) return "keep";
  put(world.record, own);
  if (now && same(now, wanted)) return "keep";
  world.codexServer = wanted;
  return "write";
}

export function applied(before: World, place: Place, system: System): Verdict {
  let world = structuredClone(before);
  const kept: Agent[] = [];
  for (const agent of ["codex", "claude"] as const) {
    const draft = structuredClone(world);
    const root = agent === "claude" ? draft.claudeSettings : draft.codexHooks;
    const steps = [
      agent === "claude" ? applyClaudeServer(draft, place, system) : applyCodexServer(draft, place, system),
      ...EVENTS[agent].map((spec) => applyHook(draft, root, agent, spec, place, system)),
    ];
    if (steps.includes("conflict")) kept.push(agent);
    else world = draft;
  }
  return { world, kept };
}
