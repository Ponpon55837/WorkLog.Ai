import { realpathSync } from "node:fs";
import { resolve } from "node:path";

/** `H` is what a head is: the storage's `SeenHead` in the server (the checkout, the commit and the branch of one read, and which checkout it was), so a head that was not observed cannot be stored here. */
export interface ObservedSegmentStart<H = unknown> {
  at: string;
  tool: string;
  head?: H;
}

/** @internal test-only. Only these reads mean an Agent is picking up new work; a write (including a closeout write after the previous task) never opens a segment. */
export const SEGMENT_OPENING_TOOLS: ReadonlySet<string> = new Set([
  "work_get_context",
  "work_recall",
  "work_search",
  "work_get_file_history",
  "work_get_project_status",
]);

export function opensSegment(tool: string): boolean {
  return SEGMENT_OPENING_TOOLS.has(tool);
}

/** Oldest project is dropped first so a long-lived process stays bounded. */
const MAX_OBSERVED_PROJECTS = 64;

/**
 * The key of a checkout's segment: its real path, as the file system spells it (`realpathSync.native`), so a link, a
 * trailing separator and, on a file system that ignores case, another spelling of the case are one key, and two
 * folders that differ only in case on a file system that keeps it are two. A folder that cannot be resolved keeps its
 * absolute path. The case is never changed here: whether two spellings are one folder is the file system's to say.
 * @internal test-only
 */
export function segmentObserverKey(projectRoot: string): string {
  const absolute = resolve(projectRoot);
  try {
    return realpathSync.native(absolute);
  } catch {
    return absolute;
  }
}

function evictOldest(entries: Map<string, unknown>, limit: number): void {
  if (entries.size < limit) return;
  const oldest = entries.keys().next();
  if (!oldest.done) entries.delete(oldest.value);
}

/** One Claude Desktop process may serve several chats, so the observed start can predate the conversation; the store labels and caps it. */
export class SegmentObserver<H = unknown> {
  private readonly starts = new Map<string, ObservedSegmentStart<H>>();
  private readonly lastSaves = new Map<string, string>();

  public constructor(
    private readonly now: () => Date = () => new Date(),
    private readonly maxProjects: number = MAX_OBSERVED_PROJECTS,
  ) {}

  public record(projectRoot: string, tool: string, observeHead?: () => H | undefined): void {
    const key = segmentObserverKey(projectRoot);
    if (this.starts.has(key)) return;
    evictOldest(this.starts, this.maxProjects);
    let head: H | undefined;
    try {
      head = observeHead?.();
    } catch {
      head = undefined;
    }
    this.starts.set(key, { at: this.now().toISOString(), tool, ...(head ? { head } : {}) });
  }

  public peek(projectRoot: string): ObservedSegmentStart<H> | undefined {
    return this.starts.get(segmentObserverKey(projectRoot));
  }

  public lastSaveAt(projectRoot: string): string | undefined {
    return this.lastSaves.get(segmentObserverKey(projectRoot));
  }

  /** A start record claims the segment, so the next call begins the next work's segment; the last save time is untouched. */
  public clearStart(projectRoot: string): void {
    this.starts.delete(segmentObserverKey(projectRoot));
  }

  public reset(projectRoot: string): void {
    const key = segmentObserverKey(projectRoot);
    this.starts.delete(key);
    this.lastSaves.delete(key);
    evictOldest(this.lastSaves, this.maxProjects);
    this.lastSaves.set(key, this.now().toISOString());
  }
}
