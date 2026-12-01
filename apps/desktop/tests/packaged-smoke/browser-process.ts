export interface BrowserCandidate {
  readonly commandLine: string;
  readonly executable: string | undefined;
}

// Main executables only: helpers such as macOS's `com.apple.WebKit.*` also serve other apps.
const BROWSER_COMMANDS =
  /(^|[\\/])(Safari|Google Chrome|google-chrome(-stable)?|chrome|chromium(-browser)?|msedge|firefox)(\.exe)?( |$)/i;
const FIREFOX_COMMAND = /(^|[\\/])firefox(\.exe)?( |$)/i;
const FIREFOX_BACKGROUND_TASK_TOKEN = "--backgroundtask";

function namesDashboard(commandLine: string, dashboardPort: number | undefined): boolean {
  if (dashboardPort === undefined) return false;
  return [`127.0.0.1:${dashboardPort}`, `localhost:${dashboardPort}`].some((address) => commandLine.includes(address));
}

/**
 * Whether `candidate` is an external browser. One exception: Firefox in background-task mode (`firefox.exe
 * --backgroundtask …`) has no window and is not what `shell.openExternal` starts. On Windows the Task Scheduler runs the
 * "Firefox Default Browser Agent" this way (`--backgroundtask defaultagent do-task <id>`) whenever it is due, so it can
 * appear during any test on a machine with Firefox, CI runners included. It still counts when its command line names the
 * Dashboard (`dashboardPort`), since then the App may have started it.
 */
export function isExternalBrowser(candidate: BrowserCandidate, dashboardPort?: number): boolean {
  const command = candidate.executable ?? candidate.commandLine;
  if (!BROWSER_COMMANDS.test(command)) return false;
  return !isFirefoxBackgroundTask(candidate) || namesDashboard(candidate.commandLine, dashboardPort);
}

/** Whether `candidate` is Firefox in background-task mode (`firefox.exe --backgroundtask …`). */
function isFirefoxBackgroundTask(candidate: BrowserCandidate): boolean {
  return (
    FIREFOX_COMMAND.test(candidate.executable ?? candidate.commandLine) &&
    candidate.commandLine.split(/\s+/).includes(FIREFOX_BACKGROUND_TASK_TOKEN)
  );
}

/** Slack for creation times: `ps` reports whole seconds of elapsed time, so a start time is only that exact. */
const START_TOLERANCE_MS = 2_000;
/** How much earlier than its parent a child may look created: `ps` elapsed times are whole seconds. */
const CHILD_CLOCK_TOLERANCE_MS = 1_000;

/** The fields of a scanned process that the tree and the attribution logic read. */
export interface TreeProcess {
  readonly pid: number;
  readonly ppid: number;
  readonly commandLine: string;
  /** Epoch milliseconds; undefined when the platform scan did not report it. */
  readonly startedAt?: number | undefined;
}

/** What was running when a test (or the worker's first test) began: told apart by creation time, else by pid and command. */
export interface BrowserSnapshot {
  readonly takenAt: number;
  readonly processes: ReadonlyArray<{ readonly pid: number; readonly commandLine: string }>;
}

/**
 * Whether `child` can be a child of `parent`: it names `parent`'s pid and, where both creation times are known, was not
 * created before it (Windows reuses pids and keeps a dead parent's pid as `ppid`, so an older process naming a pid that now
 * belongs to a newer one is not its child). `ps` reports times to the second, hence the one-second allowance.
 */
export function isChildOf(
  child: { readonly ppid: number; readonly startedAt?: number | undefined },
  parent: { readonly pid: number; readonly startedAt?: number | undefined },
): boolean {
  if (child.ppid !== parent.pid) return false;
  if (child.startedAt === undefined || parent.startedAt === undefined) return true;
  return child.startedAt + CHILD_CLOCK_TOLERANCE_MS >= parent.startedAt;
}

/**
 * The processes of `snapshot` named in `rootPids` together with all their descendants. Every link is checked against the
 * parent as it is in the snapshot (see `isChildOf`): a root that is not in the snapshot is gone, and a process naming a gone
 * parent's pid is not taken in by that pid alone, so a reused pid never pulls unrelated processes into the tree.
 */
export function descendantsOf<
  T extends { readonly pid: number; readonly ppid: number; readonly startedAt?: number | undefined },
>(snapshot: readonly T[], rootPids: Iterable<number>): T[] {
  const roots = new Set(rootPids);
  const members = new Map<number, T>();
  for (const candidate of snapshot) if (roots.has(candidate.pid)) members.set(candidate.pid, candidate);
  let grew = true;
  while (grew) {
    grew = false;
    for (const candidate of snapshot) {
      if (members.has(candidate.pid)) continue;
      const parent = members.get(candidate.ppid);
      if (!parent || !isChildOf(candidate, parent)) continue;
      members.set(candidate.pid, candidate);
      grew = true;
    }
  }
  return snapshot.filter((candidate) => members.get(candidate.pid) === candidate);
}

/**
 * Whether `candidate` was created clearly before `takenAt`, so the test that began at `takenAt` cannot have started it.
 * False when the creation time is unknown (the caller then falls back to pid plus command line).
 */
export function createdBefore(candidate: { readonly startedAt?: number | undefined }, takenAt: number): boolean {
  return candidate.startedAt !== undefined && candidate.startedAt + START_TOLERANCE_MS <= takenAt;
}

/** Whether `candidate` is one of the snapshot's processes: the same pid and command line. */
export function inSnapshot(candidate: TreeProcess, snapshot: BrowserSnapshot): boolean {
  return snapshot.processes.some((known) => known.pid === candidate.pid && known.commandLine === candidate.commandLine);
}

/** The candidates that appeared after `snapshot`: not created before it, and not in it by pid and command line. */
export function startedSince<T extends TreeProcess>(candidates: readonly T[], snapshot: BrowserSnapshot): T[] {
  return candidates.filter(
    (candidate) => !createdBefore(candidate, snapshot.takenAt) && !inSnapshot(candidate, snapshot),
  );
}

/** Whether `live` is still the process `known` was (a pid can be reused: compare creation times, else command lines). */
function sameProcess(known: TreeProcess, live: TreeProcess): boolean {
  if (known.pid !== live.pid) return false;
  if (known.startedAt !== undefined && live.startedAt !== undefined) {
    return Math.abs(known.startedAt - live.startedAt) <= START_TOLERANCE_MS;
  }
  return known.commandLine === live.commandLine;
}

/**
 * The members of a tree still alive in `live`. `tracked` holds the tree as it was before it was ended (the pids, so
 * orphans that no longer name a tracked parent are still found); every child of a tracked process that shows up later is
 * added to it, so the next call waits for those too. Returns the live processes of the tree; empty means it is gone.
 */
export function survivingTree<T extends TreeProcess>(tracked: Map<number, T>, live: readonly T[]): T[] {
  let grew = true;
  while (grew) {
    grew = false;
    for (const candidate of live) {
      if (tracked.has(candidate.pid)) continue;
      const parent = tracked.get(candidate.ppid);
      // Only a parent still alive as the same process vouches for a new child, and only one created after it.
      if (!parent || !live.some((member) => sameProcess(parent, member)) || !isChildOf(candidate, parent)) continue;
      tracked.set(candidate.pid, candidate);
      grew = true;
    }
  }
  return live.filter((candidate) => {
    const known = tracked.get(candidate.pid);
    return known !== undefined && sameProcess(known, candidate);
  });
}

/**
 * The ancestors of `start`, nearest first, found by walking parent pids through `processes`. The walk stops at a missing
 * parent, at a cycle, and at an ancestor created after any process below it on the walk (a reused pid: Windows keeps a dead
 * parent's pid as `ppid`). Each ancestor is compared with the earliest creation time on the walk, not only with its direct
 * child, so the check also holds across a process whose time is unknown.
 */
function verifiedAncestors<T extends TreeProcess>(start: T, processes: readonly T[]): T[] {
  const byPid = new Map(processes.map((member) => [member.pid, member]));
  const visited = new Set<number>([start.pid]);
  const ancestors: T[] = [];
  let child = start;
  let earliest = start.startedAt;
  for (;;) {
    const parent = byPid.get(child.ppid);
    if (!parent || visited.has(parent.pid)) return ancestors;
    if (
      earliest !== undefined &&
      parent.startedAt !== undefined &&
      earliest + CHILD_CLOCK_TOLERANCE_MS < parent.startedAt
    )
      return ancestors;
    if (parent.startedAt !== undefined)
      earliest = earliest === undefined ? parent.startedAt : Math.min(earliest, parent.startedAt);
    visited.add(parent.pid);
    ancestors.push(parent);
    child = parent;
  }
}

/**
 * Whether `candidate` belongs to a Firefox background task: its nearest ancestor that is a browser executable (see
 * `verifiedAncestors`) is Firefox in background-task mode whose command line does not name the Dashboard. Such a task may
 * start its own `-contentproc` children, which carry no `--backgroundtask` token. A child of a normal browser main process,
 * already running or not, is not excluded: `shell.openExternal` into a running browser shows up exactly as a new child there.
 */
export function inFirefoxBackgroundTask(
  candidate: TreeProcess & BrowserCandidate,
  processes: ReadonlyArray<TreeProcess & BrowserCandidate>,
  dashboardPort?: number,
): boolean {
  const browser = verifiedAncestors(candidate, processes).find((ancestor) =>
    BROWSER_COMMANDS.test(ancestor.executable ?? ancestor.commandLine),
  );
  return (
    browser !== undefined && isFirefoxBackgroundTask(browser) && !namesDashboard(browser.commandLine, dashboardPort)
  );
}

/** Seconds from `ps` elapsed time (`[[dd-]hh:]mm:ss`); undefined when it does not parse. */
export function parseElapsedSeconds(text: string): number | undefined {
  const match = /^(?:(?:(\d+)-)?(\d+):)?(\d+):(\d+)$/.exec(text.trim());
  if (!match) return undefined;
  const [, days, hours, minutes, seconds] = match;
  return ((Number(days ?? 0) * 24 + Number(hours ?? 0)) * 60 + Number(minutes)) * 60 + Number(seconds);
}

/**
 * One line for a failure message: pid, executable, the parent pid with its executable and the start of its command line
 * when the parent is still alive (`parent.executable` is what the caller resolved for it; `parent.alive` false prints
 * "gone"), creation time when known, and the start of the command line. The parent's command line tells, for example,
 * whether it was a Firefox background task.
 */
export function describeProcessLine(
  candidate: TreeProcess & { readonly executable: string | undefined },
  parent: {
    readonly alive: boolean;
    readonly executable: string | undefined;
    readonly commandLine?: string | undefined;
  },
  commandLimit: number,
): string {
  const parentCommand =
    parent.commandLine === undefined ? "" : ` (command: ${parent.commandLine.slice(0, commandLimit)})`;
  const parentText = !parent.alive
    ? `parent pid ${candidate.ppid} (gone)`
    : `parent pid ${candidate.ppid} ${parent.executable ?? "(executable unknown)"}${parentCommand}`;
  const started = candidate.startedAt === undefined ? "" : ` started ${new Date(candidate.startedAt).toISOString()}`;
  return `  pid ${candidate.pid} ${candidate.executable ?? "(executable unknown)"} [${parentText}]${started} ${candidate.commandLine.slice(0, commandLimit)}`;
}

/** What names this run's own processes: its sandbox root and the Dashboard port of the test that is cleaning up. */
export interface RunMarkers {
  readonly sandboxRoot?: string | undefined;
  readonly dashboardPort?: number | undefined;
}

export interface ProtectedProcess extends TreeProcess {
  readonly pid: number;
  readonly ppid: number;
}

export interface ProtectionDecision {
  readonly kept: ReadonlySet<number>;
  /** Pids kept only because they look older than the run, with the numbers that decided it. */
  readonly olderThanRun: ReadonlyMap<number, { readonly startedAt: number; readonly runStartedAt: number }>;
}

function namesRun(commandLine: string, markers: RunMarkers, windows: boolean): boolean {
  const text = windows ? commandLine.toLowerCase() : commandLine;
  const root = markers.sandboxRoot;
  if (root !== undefined && root.length > 0) {
    const forms = new Set([root, root.replaceAll("\\", "/"), root.replaceAll("/", "\\")]);
    for (const form of forms) if (text.includes(windows ? form.toLowerCase() : form)) return true;
  }
  return markers.dashboardPort !== undefined && namesDashboard(text, markers.dashboardPort);
}

/**
 * The pids a test must never end. Always: pids 0 and 4, `ownPid` and its verified ancestors (see `verifiedAncestors`), so
 * a process that reuses a dead ancestor's pid is not protected. Also every process created before `runStartedAt`, unless
 * its command line names this run (its sandbox root or Dashboard port), which a process older than the run cannot do.
 */
export function protectedProcessIds(
  processes: readonly ProtectedProcess[],
  ownPid: number,
  runStartedAt: number,
  markers: RunMarkers = {},
  windows = false,
): ProtectionDecision {
  const kept = new Set<number>([0, 4, ownPid]);
  const own = processes.find((candidate) => candidate.pid === ownPid);
  if (own) for (const ancestor of verifiedAncestors(own, processes)) kept.add(ancestor.pid);
  const olderThanRun = new Map<number, { startedAt: number; runStartedAt: number }>();
  for (const candidate of processes) {
    if (kept.has(candidate.pid)) continue;
    if (candidate.startedAt === undefined || candidate.startedAt >= runStartedAt) continue;
    if (namesRun(candidate.commandLine, markers, windows)) continue;
    kept.add(candidate.pid);
    olderThanRun.set(candidate.pid, { startedAt: candidate.startedAt, runStartedAt });
  }
  return { kept, olderThanRun };
}
