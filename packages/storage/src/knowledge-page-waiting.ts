/**
 * Which of the Sessions a page waits for are about it, for the page's reminder (#725). `related` is certain: linked to a
 * cited Session, or sharing a file with one. `undetermined` cannot be told, because the Session's files or a cited
 * source's are unknown. The rest are not about the page.
 */
import { compareSqlText } from "./sql-text-order.js";
import {
  atOrBefore,
  candidateUnder,
  knownFiles,
  type PageBasis,
  type PagePoint,
  type ProgressSession,
} from "./knowledge-page-progress.js";

export interface PageWaiting {
  related: Set<string>;
  undetermined: number;
}

type Place = "related" | "undetermined" | "unrelated";

/** The place of one Session under the page's basis now, its sets built once. */
export function placeUnder({ basis, evidence }: PageBasis): (session: ProgressSession) => Place | undefined {
  const cited = new Set(basis.cited);
  const matters = candidateUnder({ ...basis, lack: false });
  const none: ReadonlySet<string> = new Set();
  return ({ id, files }) => {
    if (cited.has(id)) return undefined;
    if (matters(id, files ?? none).sure) return "related";
    return knownFiles(files) && evidence === "full" ? "unrelated" : "undetermined";
  };
}

/**
 * A project's Sessions from the earliest position of its pages on, read once and grouped by file, so a page costs the
 * Sessions that share its files and not every Session after its position.
 */
export class SessionsAfter {
  private readonly at = new Map<string, number>();
  private readonly byFile = new Map<string, number[]>();
  private readonly unknown: number[] = [];

  /** `sessions` in (completion, id) order. */
  public constructor(private readonly sessions: readonly ProgressSession[]) {
    sessions.forEach(({ id, files }, index) => {
      this.at.set(id, index);
      const known = knownFiles(files);
      if (!known) this.unknown.push(index);
      else
        for (const file of known) {
          const holders = this.byFile.get(file);
          if (holders) holders.push(index);
          else this.byFile.set(file, [index]);
        }
    });
  }

  /** `placeUnder` of every Session after `position`. */
  public waiting(position: PagePoint, { basis, evidence }: PageBasis): PageWaiting {
    const start = firstIndex(this.sessions.length, (index) => !atOrBefore(this.sessions[index]!, position));
    const cited = new Set(basis.cited);
    const related = new Set<string>();
    const add = (index: number) => {
      const { id, completedAt } = this.sessions[index]!;
      if (!cited.has(id)) related.add(`${id}@${completedAt}`);
    };
    for (const id of basis.linked) {
      const index = this.at.get(id);
      if (index !== undefined && index >= start) add(index);
    }
    for (const file of basis.files) for (const index of from(this.byFile.get(file) ?? [], start)) add(index);
    if (evidence === "full") {
      const untold = from(this.unknown, start).filter((index) => {
        const { id, completedAt } = this.sessions[index]!;
        return !cited.has(id) && !related.has(`${id}@${completedAt}`);
      });
      return { related, undetermined: untold.length };
    }
    const citedAfter = basis.cited.filter((id) => (this.at.get(id) ?? -1) >= start).length;
    return { related, undetermined: this.sessions.length - start - citedAfter - related.size };
  }
}

/** The first of `count` ascending indexes that `holds`, or `count`. */
function firstIndex(count: number, holds: (index: number) => boolean): number {
  let low = 0;
  let high = count;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (holds(middle)) high = middle;
    else low = middle + 1;
  }
  return low;
}

function from(indexes: readonly number[], start: number): readonly number[] {
  return indexes.slice(firstIndex(indexes.length, (at) => indexes[at]! >= start));
}

export function byPosition(left: ProgressSession, right: ProgressSession): number {
  return compareSqlText(left.completedAt, right.completedAt) || compareSqlText(left.id, right.id);
}
