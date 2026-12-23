/**
 * How a page's progress crosses a file. A file holds no revision and no basis, so the exporter stops the position before
 * the first Session still pending, and the importer only passes what that position vouches for. No side of it takes the
 * further of two positions.
 */
import {
  atOrBefore,
  candidateUnder,
  pageBasis,
  type PagePoint,
  type ProgressSession,
  type ReviewBasis,
} from "./knowledge-page-progress.js";
import { compareSqlText } from "./sql-text-order.js";

const compareByKey = (left: ProgressSession, right: ProgressSession) =>
  compareSqlText(left.completedAt, right.completedAt) || compareSqlText(left.id, right.id);

const compareByArrival = (left: ProgressSession, right: ProgressSession) =>
  left.revision - right.revision || compareSqlText(left.id, right.id);

/** One machine's Sessions of a project and their links, as stored or as an import leaves them. */
export interface PageWorld {
  sessions: ReadonlyMap<string, ProgressSession>;
  linkedOf: (sessionId: string) => Iterable<string>;
}

/** A world with its visible Sessions in the two orders the formulas walk, sorted once for every page of a project. */
export interface OrderedWorld extends PageWorld {
  byKey: readonly ProgressSession[];
  byArrival: readonly ProgressSession[];
}

export function orderedWorld({ sessions, linkedOf }: PageWorld): OrderedWorld {
  const visible = [...sessions.values()].filter((session) => session.visible);
  return {
    sessions,
    linkedOf,
    byKey: [...visible].sort(compareByKey),
    byArrival: [...visible].sort(compareByArrival),
  };
}

/** The index of the first item past a sorted run that `inRun` accepts, by halving. */
function runEnd<T>(items: readonly T[], inRun: (item: T) => boolean): number {
  let low = 0;
  let high = items.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (inRun(items[middle]!)) low = middle + 1;
    else high = middle;
  }
  return low;
}

export type PageSections = ReadonlyArray<{ sourceSessionIds?: string[] }>;

export function worldBasis(world: PageWorld, sections: PageSections) {
  return pageBasis(
    sections.map((section) => ({ sourceSessionIds: section.sourceSessionIds ?? [] })),
    (id) => world.sessions.get(id)?.citedFiles,
    world.linkedOf,
  );
}

export type Vouched = (session: ProgressSession) => boolean;

/**
 * `G' = { s in G : not candidate(s, after) or candidate(s, file) }`, G the file's Sessions the import adds, updates or
 * finds identical, at or before the file's position.
 */
export function vouchedBy(
  file: PageWorld,
  carried: ReadonlySet<string>,
  through: PagePoint,
  sections: PageSections,
  after: ReviewBasis,
): Vouched {
  const inFile = candidateUnder(worldBasis(file, sections).basis);
  const here = candidateUnder(after);
  return (session) => {
    const theirs = file.sessions.get(session.id);
    if (!theirs || !carried.has(session.id) || !atOrBefore(theirs, through)) return false;
    return !here(session.id, session.files) || inFile(session.id, theirs.files);
  };
}

/** Formula 1: how far the same content moves this machine's position, along the Sessions after it by key. */
export function advancedPosition(after: OrderedWorld, position: PagePoint, vouched: Vouched): PagePoint {
  let last: ProgressSession | undefined;
  for (let index = runEnd(after.byKey, (s) => atOrBefore(s, position)); index < after.byKey.length; index += 1) {
    const session = after.byKey[index]!;
    if (!vouched(session)) break;
    last = session;
  }
  return last ? { completedAt: last.completedAt, id: last.id } : position;
}

/**
 * Formula 2: the reviewed revision after formula 1, along the arrivals at or before the new position. `unread` are the
 * cited ones it passes that the file does not vouch for.
 */
export function advancedRevision(
  after: OrderedWorld,
  basis: ReviewBasis,
  position: PagePoint,
  revision: number,
  vouched: Vouched,
): { revision: number; unread: string[] } {
  const cited = new Set(basis.cited);
  const passed: number[] = [];
  const unread: ProgressSession[] = [];
  let stop = Number.NaN;
  for (let index = runEnd(after.byArrival, (s) => s.revision <= revision); index < after.byArrival.length; index += 1) {
    const session = after.byArrival[index]!;
    if (!atOrBefore(session, position)) continue;
    const known = vouched(session);
    if (cited.has(session.id)) {
      if (!known) unread.push(session);
      continue;
    }
    if (!known) {
      stop = session.revision;
      break;
    }
    passed.push(session.revision);
  }
  // A revision shared with the Session that stopped the run is not covered.
  const reached = passed.reduce((r, e) => (e >= stop ? r : Math.max(r, e)), revision);
  return { revision: reached, unread: unread.filter((s) => s.revision <= reached).map((s) => s.id) };
}

export interface AdoptedProgress {
  position: PagePoint;
  revision: number;
  /** The passed Sessions no one vouched for and nothing cites. */
  unlisted: string[];
  /** The passed ones no one vouched for that the page cites. */
  unread: string[];
}

/** Formula 3: the progress of a page whose content came from the file, from the start of this machine's Sessions. */
export function adoptedProgress(
  after: OrderedWorld,
  basis: ReviewBasis,
  through: PagePoint,
  revision: number,
  vouched: Vouched,
): AdoptedProgress {
  const candidate = candidateUnder(basis);
  const cited = new Set(basis.cited);
  const unlisted: string[] = [];
  const unread: string[] = [];
  let count = 0;
  let reached = revision;
  let stopped = false;
  for (; count < after.byKey.length; count += 1) {
    const session = after.byKey[count]!;
    if (!atOrBefore(session, through)) break;
    const known = vouched(session);
    if (!known && candidate(session.id, session.files)) {
      stopped = true;
      break;
    }
    reached = Math.max(reached, session.revision);
    if (!known) (cited.has(session.id) ? unread : unlisted).push(session.id);
  }
  const last = after.byKey[count - 1];
  const position = !stopped ? through : last ? { completedAt: last.completedAt, id: last.id } : { completedAt: "" };
  return { position, revision: reached, unlisted, unread };
}
