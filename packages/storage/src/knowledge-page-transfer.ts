/**
 * How a page's progress crosses a file. A file holds no revision and no basis, so the exporter stops the position before
 * the first Session still pending, and the importer only passes what that position vouches for. No side of it takes the
 * further of two positions.
 */
import {
  arrivalWaits,
  atOrBefore,
  candidateUnder,
  pageBasis,
  type PagePoint,
  type ProgressSession,
  type ReviewBasis,
} from "./knowledge-page-progress.js";
import { compareSqlText } from "./sql-text-order.js";
import { not } from "./two-answers.js";

const compareByKey = (left: ProgressSession, right: ProgressSession) =>
  compareSqlText(left.completedAt, right.completedAt) || compareSqlText(left.id, right.id);

const compareByArrival = (left: ProgressSession, right: ProgressSession) =>
  left.revision - right.revision || compareSqlText(left.id, right.id);

/** One machine's Sessions of a project and their links, as stored or as an import leaves them. */
export interface PageWorld<S extends ProgressSession = ProgressSession> {
  sessions: ReadonlyMap<string, S>;
  linkedOf: (sessionId: string) => Iterable<string>;
}

/** A world with its visible Sessions in the two orders the formulas walk, sorted once for every page of a project. */
export interface OrderedWorld<S extends ProgressSession = ProgressSession> extends PageWorld<S> {
  byKey: readonly S[];
  byArrival: readonly S[];
}

export function orderedWorld<S extends ProgressSession>({ sessions, linkedOf }: PageWorld<S>): OrderedWorld<S> {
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

export type PageSections = ReadonlyArray<{ sourceSessionIds: string[] }>;

export function worldBasis(world: PageWorld, sections: PageSections) {
  return pageBasis(sections, (id) => world.sessions.get(id)?.citedFiles, world.linkedOf);
}

export type Vouched = (session: ProgressSession) => boolean;

/**
 * `G' = { s in G : not candidate(s, after) or candidate(s, file) }`, G the file's Sessions the import adds, updates or
 * finds identical, at or before the file's position. Both have to be sure: what nobody can read vouches for nothing.
 */
export function vouchedBy(
  file: PageWorld,
  carried: ReadonlySet<string>,
  through: PagePoint,
  sections: PageSections,
  after: ReviewBasis,
): Vouched {
  const { basis, surelyLacks } = worldBasis(file, sections);
  const inFile = candidateUnder({ ...basis, lack: surelyLacks });
  const here = candidateUnder(after);
  return (session) => {
    const theirs = file.sessions.get(session.id);
    if (!theirs || !carried.has(session.id) || !atOrBefore(theirs, through)) return false;
    return not(here(session.id, session.files)).sure || inFile(session.id, theirs.files).sure;
  };
}

/**
 * Formula 1: how far the same content moves this machine's position, along the Sessions after it by key. It stays while
 * `∃ x < p : t(x) = t(p) ∧ e > r ∧ x ∉ cited ∧ ¬vouched(x)`: x waits by its instant alone (`arrivalWaits`), so from a
 * later position it would count as older work, seen by nobody. Cost: the Sessions of the instant and those passed.
 */
export function advancedPosition(
  after: OrderedWorld,
  basis: ReviewBasis,
  position: PagePoint,
  revision: number,
  vouched: Vouched,
): PagePoint {
  const cited = new Set(basis.cited);
  const next = runEnd(after.byKey, (s) => atOrBefore(s, position));
  for (let index = next - 1; after.byKey[index]?.completedAt === position.completedAt; index -= 1) {
    const session = after.byKey[index]!;
    if (session.id === position.id || cited.has(session.id)) continue;
    if (session.revision > revision && !vouched(session)) return position;
  }
  let last: ProgressSession | undefined;
  for (let index = next; index < after.byKey.length; index += 1) {
    const session = after.byKey[index]!;
    if (!vouched(session)) break;
    last = session;
  }
  return last ? { completedAt: last.completedAt, id: last.id } : position;
}

/** Formula 2: the reviewed revision after formula 1, along the uncited arrivals at or before the new position. */
export function advancedRevision(
  after: OrderedWorld,
  basis: ReviewBasis,
  position: PagePoint,
  revision: number,
  vouched: Vouched,
): number {
  const cited = new Set(basis.cited);
  const passed: number[] = [];
  let stop = Number.NaN;
  for (let index = runEnd(after.byArrival, (s) => s.revision <= revision); index < after.byArrival.length; index += 1) {
    const session = after.byArrival[index]!;
    if (!atOrBefore(session, position) || cited.has(session.id)) continue;
    if (!vouched(session)) {
      stop = session.revision;
      break;
    }
    passed.push(session.revision);
  }
  // A revision shared with the Session that stopped the run is not covered.
  return passed.reduce((r, e) => (e >= stop ? r : Math.max(r, e)), revision);
}

export interface AdoptedProgress {
  position: PagePoint;
  revision: number;
  /** The passed Sessions no one vouched for and nothing cites. */
  unlisted: string[];
}

/**
 * Formula 3: the progress of a page whose content came from the file, from the start of this machine's Sessions. It stops
 * at the first one the file does not vouch for that waits at the file's position (`arrivalWaits`).
 */
export function adoptedProgress(
  after: OrderedWorld,
  basis: ReviewBasis,
  through: PagePoint,
  revision: number,
  vouched: Vouched,
): AdoptedProgress {
  const waits = arrivalWaits(basis, through);
  const cited = new Set(basis.cited);
  const unlisted: string[] = [];
  let count = 0;
  let reached = revision;
  let stopped = false;
  for (; count < after.byKey.length; count += 1) {
    const session = after.byKey[count]!;
    if (!atOrBefore(session, through)) break;
    const known = vouched(session);
    if (!known && waits(session, session.files)) {
      stopped = true;
      break;
    }
    reached = Math.max(reached, session.revision);
    if (!known && !cited.has(session.id)) unlisted.push(session.id);
  }
  const last = after.byKey[count - 1];
  const position = !stopped ? through : last ? { completedAt: last.completedAt, id: last.id } : { completedAt: "" };
  return { position, revision: reached, unlisted };
}
