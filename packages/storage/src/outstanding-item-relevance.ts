const ISSUE_REFERENCE = /(?<![\w&])#(\d{1,7})\b(?!\.\d)|\/(?:issues|pull)\/(\d{1,7})\b/g;
const ISSUE_RANGE = /(?<![\w&])#(\d{1,7})\s*[-–—~～]\s*#(\d{1,7})\b(?!\.\d)/g;
const MAX_ISSUE_RANGE_WIDTH = 50;
const VERSION_REFERENCE = /(?<![\w.])v?(\d{1,3}\.\d{1,3}\.\d{1,3})(?!\w|\.\d)/g;

// An issue or pull request as `#1`, `PR 1`, `owner/repo#1` or a `/pull/1` or `/issues/1` link; `&#1;` is an entity.
const ITEM_REFERENCE =
  /(?:(?<![\w.-])([\w.-]+\/[\w.-]+)(?:#|\/(?:issues|pull)\/)|(?<!&)#|\b(?:PRs?|pull requests?|issues?)[\s#:-]*)(\d{1,7})(?!\w|\.\d)/gi;

type IssueSpan = readonly [first: number, last: number];

/** What a text names, the numbers as merged spans, so that a range costs one span however wide it is. */
export interface ItemReferences {
  numbers: readonly IssueSpan[];
  /** The numbers written somewhere in the text without a repository. */
  unqualified: readonly IssueSpan[];
  /** The `owner/repo`s, in lower case, of the numbers written with one; the keys ascend. */
  repositories: ReadonlyMap<number, ReadonlySet<string>>;
}

/** Sorted spans, no two of them overlapping or adjacent. O(n log n). */
function mergedSpans(spans: readonly IssueSpan[]): IssueSpan[] {
  const merged: Array<[number, number]> = [];
  for (const [first, last] of [...spans].sort((left, right) => left[0] - right[0])) {
    const open = merged.at(-1);
    if (open && first <= open[1] + 1) open[1] = Math.max(open[1], last);
    else merged.push([first, last]);
  }
  return merged;
}

/** The first of the merged spans that ends at `first` or after it, asked with `first` never descending: O(spans) in all. */
function spanCursor(spans: readonly IssueSpan[]) {
  let at = 0;
  return (first: number): IssueSpan | undefined => {
    while (at < spans.length && spans[at]![1] < first) at += 1;
    return spans[at];
  };
}

/** Whether one of the merged spans holds `first..last`, asked as `spanCursor` is. */
function spanHolder(spans: readonly IssueSpan[]) {
  const spanFrom = spanCursor(spans);
  return (first: number, last: number): boolean => {
    const span = spanFrom(first);
    return span !== undefined && span[0] <= first && last <= span[1];
  };
}

/**
 * The issue numbers of a text as it writes them, one span each.
 * @internal test-only: exported for the tests of which numbers a text names.
 */
export function issueSpansIn(text: string): IssueSpan[] {
  const spans: IssueSpan[] = [];
  for (const match of text.matchAll(ISSUE_REFERENCE)) {
    const number = Number(match[1] ?? match[2]);
    spans.push([number, number]);
  }
  for (const match of text.matchAll(ISSUE_RANGE)) {
    const first = Number(match[1]);
    const last = Number(match[2]);
    if (first < last && last - first <= MAX_ISSUE_RANGE_WIDTH) spans.push([first, last]);
  }
  return spans;
}

/** The numbers of `issueSpansIn` as merged spans, which `spansOverlap` takes. */
export function mergedIssueSpansIn(text: string): readonly IssueSpan[] {
  return mergedSpans(issueSpansIn(text));
}

/**
 * The issue numbers and versions a text names: every number of `issueSpansIn` (so `#0571` is `#571`, and a range names
 * the numbers inside it) and every version without its `v`. Two texts share an identifier exactly when their spans
 * overlap or their versions intersect.
 */
export function identifiersIn(text: string): Set<string> {
  const found = new Set<string>();
  for (const [first, last] of issueSpansIn(text))
    for (let number = first; number <= last; number += 1) found.add(`#${number}`);
  for (const match of text.matchAll(VERSION_REFERENCE)) found.add(match[1] as string);
  return found;
}

/** The issues and pull requests a text names, however it writes them; a range names the numbers inside it. */
export function referencesIn(text: string): ItemReferences {
  const plain = text.normalize("NFKC");
  const unqualified: IssueSpan[] = [];
  const qualified: Array<{ number: number; repository: string }> = [];
  for (const [, repository, digits] of plain.matchAll(ITEM_REFERENCE)) {
    const number = Number(digits);
    if (repository) qualified.push({ number, repository: repository.toLowerCase() });
    else unqualified.push([number, number]);
  }
  for (const [first, last] of issueSpansIn(plain)) if (last - first > 1) unqualified.push([first + 1, last - 1]);
  const repositories = new Map<number, Set<string>>();
  for (const { number, repository } of qualified.sort((left, right) => left.number - right.number)) {
    const named = repositories.get(number);
    if (named) named.add(repository);
    else repositories.set(number, new Set([repository]));
  }
  return {
    numbers: mergedSpans([...unqualified, ...qualified.map(({ number }): IssueSpan => [number, number])]),
    unqualified: mergedSpans(unqualified),
    repositories,
  };
}

/**
 * R(inner) ⊆ R(outer). A number written without a repository may be of any, so it equals each qualified one.
 * One forward scan of both: O(|R(inner)| + |R(outer)|).
 */
export function referencesWithin(inner: ItemReferences, outer: ItemReferences): boolean {
  const named = spanHolder(outer.numbers);
  const bare = spanHolder(outer.unqualified);
  return (
    inner.numbers.every(([first, last]) => named(first, last)) &&
    [...inner.repositories].every(
      ([number, repositories]) =>
        bare(number, number) ||
        [...repositories].every((repository) => outer.repositories.get(number)?.has(repository)),
    )
  );
}

export function sharesIdentifier(text: string, identifiers: ReadonlySet<string>): boolean {
  if (identifiers.size === 0) return false;
  for (const identifier of identifiersIn(text)) if (identifiers.has(identifier)) return true;
  return false;
}

/** Whether two lists of merged spans share a number. One forward scan of both: O(|left| + |right|). */
export function spansOverlap(left: readonly IssueSpan[], right: readonly IssueSpan[]): boolean {
  const spanFrom = spanCursor(right);
  return left.some(([first, last]) => {
    const span = spanFrom(first);
    return span !== undefined && span[0] <= last;
  });
}

export function compareBinary(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
