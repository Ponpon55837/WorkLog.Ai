import { KNOWLEDGE_CONVENTION_LIMIT } from "../../packages/core/src/index.js";

/** A mark a person gave: when, and the text it stood on. */
interface GivenMark {
  at: string;
  text: string;
}

/** What people and Agents did with one rule, as one computer knows it, written down apart from the product. */
export interface RuleTruth {
  text: string;
  /** Not archived by itself; a newer version can still hide it (`shown`). */
  own: boolean;
  replaces: string | undefined;
  /** How often the rule itself changed. Only a computer with the newest copy changes it, so the larger is the newer. */
  changes: number;
  /** The mark the last archive took, on the computer where the rule was archived; the history of the rule says it. */
  took: GivenMark | undefined;
  /** The mark the last archive that took one took; a rule archived again without its mark lost it before. */
  lost: GivenMark | undefined;
  /** The time of the mark the rule has here. */
  mark: string | undefined;
  /** Here the rule was archived or replaced under its mark, and no person has said anything of the mark since. */
  archivedUnderMark: boolean;
  /** Whether the rule ever had a mark here. */
  had: boolean;
  /** A person here took the mark away, or archived the rule after it had one. */
  no: boolean;
  /** The rule was reported as not holding after it had a mark, and no person marked it again. */
  doubt: boolean;
}

type PutBack = "restored" | "text_changed" | "needs_review" | "convention_limit_reached";

/** A Session that reports a rule as not holding; `changes` counts as it does for a rule. */
interface ReportTruth {
  rule: string;
  voided: boolean;
  changes: number;
}

export class ComputerTruth {
  constructor(
    readonly rules = new Map<string, RuleTruth>(),
    readonly reports = new Map<string, ReportTruth>(),
  ) {}

  copy(): ComputerTruth {
    return new ComputerTruth(
      new Map([...this.rules].map(([id, rule]) => [id, { ...rule }])),
      new Map([...this.reports].map(([id, report]) => [id, { ...report }])),
    );
  }

  record(id: string, text: string, replaces?: string): void {
    this.rules.set(id, {
      ...{ text, own: true, replaces, changes: 1, took: undefined, lost: undefined },
      ...{ mark: undefined, archivedUnderMark: false, had: false, no: false, doubt: false },
    });
    if (replaces) this.archiveBehind(id);
  }

  /** The earlier versions of a rule, the nearest first. */
  behind(id: string): string[] {
    const found: string[] = [];
    for (let at = this.rules.get(id)?.replaces; at !== undefined; at = this.rules.get(at)?.replaces) found.push(at);
    return found;
  }

  /** The earlier versions that an active `id` archives. */
  archivedBehind(id: string): string[] {
    return this.behind(id).filter((earlier) => this.rules.get(earlier)?.own);
  }

  hidden(id: string): boolean {
    return [...this.rules].some(([newer, { own }]) => own && this.behind(newer).includes(id));
  }

  shown(id: string): boolean {
    return this.rules.get(id)!.own && !this.hidden(id);
  }

  reported(id: string): boolean {
    return [...this.reports.values()].some(({ rule, voided }) => rule === id && !voided);
  }

  marked(): string[] {
    return [...this.rules].filter(([, { mark }]) => mark !== undefined).map(([id]) => id);
  }

  full(): boolean {
    return this.marked().length >= KNOWLEDGE_CONVENTION_LIMIT;
  }

  give(id: string, at: string): void {
    const given = { mark: at, had: true, no: false, doubt: false, archivedUnderMark: false };
    Object.assign(this.rules.get(id)!, given);
  }

  /** A person says that the rule is no convention, by taking the mark away or by archiving the rule. */
  refuse(id: string): void {
    const rule = this.rules.get(id)!;
    if (rule.had) Object.assign(rule, { mark: undefined, no: true, archivedUnderMark: false });
  }

  archive(id: string, by: "user" | "agent"): void {
    const rule = this.rules.get(id)!;
    this.takeBy(rule);
    if (by === "user") this.refuse(id);
    this.settle();
  }

  /** What a person sees after `restore`: the mark is back, or why it is not; nothing when there is nothing to say. */
  restore(id: string): PutBack | undefined {
    const rule = this.activate(id);
    return rule.archivedUnderMark || rule.doubt ? this.answered(id, rule.lost) : undefined;
  }

  /** The overturn of the archive that took `took`, also where the rule never had a mark on this computer. */
  overturn(id: string): PutBack | undefined {
    const { took } = this.activate(id);
    return took && this.answered(id, took);
  }

  report(session: string, rule: string): void {
    this.reports.set(session, { rule, voided: false, changes: 1 });
    this.settle();
  }

  void(session: string): void {
    const report = this.reports.get(session)!;
    Object.assign(report, { voided: true, changes: report.changes + 1 });
  }

  /** A mark does not outlive the rule being shown, and a report against it is remembered. */
  settle(): void {
    for (const [id, rule] of this.rules) {
      if (rule.had && !rule.no && this.reported(id)) {
        Object.assign(rule, { mark: undefined, doubt: true, archivedUnderMark: false });
      }
      if (rule.mark !== undefined && !this.shown(id)) Object.assign(rule, { mark: undefined, archivedUnderMark: true });
    }
  }

  private activate(id: string): RuleTruth {
    const rule = this.rules.get(id)!;
    Object.assign(rule, { own: true, changes: rule.changes + 1 });
    this.archiveBehind(id);
    return rule;
  }

  private answered(id: string, taken: GivenMark | undefined): PutBack | undefined {
    const { text, no, doubt } = this.rules.get(id)!;
    if (no) return undefined;
    if (doubt) return this.reported(id) ? "needs_review" : undefined;
    if (taken?.text !== text) return "text_changed";
    if (this.reported(id)) return "needs_review";
    if (this.full()) return "convention_limit_reached";
    this.give(id, taken.at);
    return "restored";
  }

  private takeBy(rule: RuleTruth): void {
    const took = rule.mark === undefined ? undefined : { at: rule.mark, text: rule.text };
    Object.assign(rule, { own: false, changes: rule.changes + 1, took, lost: took ?? rule.lost });
  }

  private archiveBehind(id: string): void {
    for (const earlier of this.archivedBehind(id)) this.takeBy(this.rules.get(earlier)!);
    this.settle();
  }
}

/** The file's copy of a rule over the one here: the marks and what was said of them belong to each computer. */
function mergedRule(mine: RuleTruth | undefined, sent: RuleTruth, takesNewer: boolean): RuleTruth {
  if (!mine) return { ...sent };
  if (sent.text === mine.text && sent.own === mine.own && sent.replaces === mine.replaces) {
    // The same rule on both: nothing is written over, and what was done to either is behind both.
    return { ...mine, changes: Math.max(mine.changes, sent.changes) };
  }
  if (!takesNewer || sent.changes <= mine.changes) return { ...mine };
  const { text, own, replaces, changes, took, lost } = sent;
  const merged = { ...mine, text, own, replaces, changes, took, lost };
  // A mark goes with a text a person marked on either computer. Whether the rule is shown is settled for all at once.
  if (own && text !== mine.text && sent.mark === undefined) merged.mark = undefined;
  return merged;
}

/** What an import must leave, and say of the marks, from what was written down of the two computers alone. */
export function imported(here: ComputerTruth, file: ComputerTruth, takesNewer: boolean) {
  const after = here.copy();
  for (const [id, sent] of file.rules) after.rules.set(id, mergedRule(here.rules.get(id), sent, takesNewer));
  for (const [id, sent] of file.reports) {
    const mine = here.reports.get(id);
    if (!mine || (takesNewer && sent.changes > mine.changes)) after.reports.set(id, { ...sent });
  }
  after.settle();
  const known = [...file.rules].filter(([id]) => here.rules.has(id));
  const open = known.flatMap(([id, sent]) => {
    const next = after.rules.get(id)!;
    const wanted = next.mark === undefined && !next.no && !next.doubt && !after.reported(id);
    return sent.mark !== undefined && here.rules.get(id)!.mark === undefined && wanted
      ? after.shown(id) && next.text === sent.text
        ? [{ id, at: sent.mark, stored: true }]
        : []
      : [];
  });
  // The marks of rules that are new here compete for the same places.
  const added = [...file.rules].flatMap(([id]) => {
    const { mark } = after.rules.get(id)!;
    if (here.rules.has(id) || mark === undefined) return [];
    after.rules.get(id)!.mark = undefined;
    return [{ id, at: mark, stored: false }];
  });
  const waiting = [...open, ...added].sort((left, right) => (left.at + left.id < right.at + right.id ? -1 : 1));
  const taken = waiting.slice(0, KNOWLEDGE_CONVENTION_LIMIT - after.marked().length);
  for (const { id, at } of taken) after.give(id, at);
  const differ = known.filter(([id, sent]) => {
    const { mark } = after.rules.get(id)!;
    if (sent.mark !== undefined) return mark === undefined && here.rules.get(id)!.mark === undefined;
    return sent.no && mark !== undefined;
  });
  return { after, brought: taken.length, differ: differ.length };
}
