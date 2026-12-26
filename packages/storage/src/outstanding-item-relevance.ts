const ISSUE_REFERENCE = /(?<![\w&])#(\d{1,7})\b(?!\.\d)|\/(?:issues|pull)\/(\d{1,7})\b/g;
const ISSUE_RANGE = /(?<![\w&])#(\d{1,7})\s*[-–—~～]\s*#(\d{1,7})\b(?!\.\d)/g;
const MAX_ISSUE_RANGE_WIDTH = 50;
const VERSION_REFERENCE = /(?<![\w.])v?(\d{1,3}\.\d{1,3}\.\d{1,3})(?!\w|\.\d)/g;

type IssueSpan = readonly [first: number, last: number];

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
