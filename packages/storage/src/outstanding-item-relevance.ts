const ISSUE_REFERENCE = /(?<![\w&])#(\d{1,7})\b(?!\.\d)|\/(?:issues|pull)\/(\d{1,7})\b/g;
const ISSUE_RANGE = /(?<![\w&])#(\d{1,7})\s*[-–—~～]\s*#(\d{1,7})\b(?!\.\d)/g;
const MAX_ISSUE_RANGE_WIDTH = 50;
const VERSION_REFERENCE = /(?<![\w.])v?(\d{1,3}\.\d{1,3}\.\d{1,3})(?!\w|\.\d)/g;

// An issue or pull request as `#1`, `PR 1`, `owner/repo#1` or a `/pull/1` or `/issues/1` link; `&#1;` is an entity.
const ITEM_REFERENCE =
  /(?:(?<![\w.-])([\w.-]+\/[\w.-]+)(?:#|\/(?:issues|pull)\/)|(?<!&)#|\b(?:PRs?|pull requests?|issues?)[\s#:-]*)(\d{1,7})(?!\w|\.\d)/gi;

type IssueSpan = readonly [first: number, last: number];

export interface ItemReference {
  number: number;
  /** `owner/repo` in lower case, where the text writes one. */
  repository?: string;
}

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
export function referencesIn(text: string): ItemReference[] {
  const plain = text.normalize("NFKC");
  const found: ItemReference[] = [...plain.matchAll(ITEM_REFERENCE)].map((match) => ({
    number: Number(match[2]),
    ...(match[1] ? { repository: match[1].toLowerCase() } : {}),
  }));
  for (const [first, last] of issueSpansIn(plain))
    for (let number = first + 1; number < last; number += 1) found.push({ number });
  return found;
}

/** R(inner) ⊆ R(outer). A number written without a repository may be of any, so it equals each qualified one. */
export function referencesWithin(inner: readonly ItemReference[], outer: readonly ItemReference[]): boolean {
  return inner.every((reference) =>
    outer.some(
      (other) =>
        other.number === reference.number &&
        (!other.repository || !reference.repository || other.repository === reference.repository),
    ),
  );
}

export function sharesIdentifier(text: string, identifiers: ReadonlySet<string>): boolean {
  if (identifiers.size === 0) return false;
  for (const identifier of identifiersIn(text)) if (identifiers.has(identifier)) return true;
  return false;
}

export function spansOverlap(left: readonly IssueSpan[], right: readonly IssueSpan[]): boolean {
  return left.some(([leftFirst, leftLast]) =>
    right.some(([rightFirst, rightLast]) => leftFirst <= rightLast && rightFirst <= leftLast),
  );
}

export function compareBinary(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
