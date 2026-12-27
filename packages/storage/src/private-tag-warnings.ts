import type { PrivateTagWarnings } from "@work-intelligence/core";

const MAX_LISTED_FIELDS = 10;
/** The fields of a write that hold text. Any other key is the writer's own word: no warning, and no cell, names it. */
const TEXT_FIELDS: ReadonlySet<string> = new Set(
  (
    "title summary workSummary outcomes scope decisions text verification gaps nextSteps " +
    "events details handoffContent diagrams source"
  ).split(" "),
);
/** The keys inside an event's details are all the writer's own, whatever they are called. */
const FREE_KEYS = /^events\[\d+\]\.details$/;
const PRIVATE_OPENING_TAG = /<private>/gi;
const UNCLOSED_MESSAGE =
  "An opening <private> tag has no closing tag from the same write, so nothing was masked. Remove it, then write both tags in one write.";
const STRAY_MESSAGE =
  "A closing </private> tag closes no tag from the same write, so nothing was masked. Remove the block, then write both tags in one write.";
const BOTH_MESSAGE =
  "<private> tags pair with no tag from the same write and field, so nothing was masked. Remove them, then write both tags in one write.";

const UPDATE_MESSAGE =
  "This write sent the field whole, so its <private> tags are read as text and nothing was masked by them. To hide a block in a field sent whole, select it with privateSelection against the Session's revision.";

/** The private tags one write wrote in one string that pair with no other tag the write wrote. */
export interface UnpairedPrivateTags {
  path: string;
  unclosed: number;
  stray: number;
}

function collect(value: unknown, path: string, found: UnpairedPrivateTags[]): void {
  if (typeof value === "string") {
    if (!value.includes("<")) return;
    const unclosed = value.match(PRIVATE_OPENING_TAG)?.length ?? 0;
    if (unclosed > 0) found.push({ path, unclosed, stray: 0 });
  } else if (Array.isArray(value)) {
    value.forEach((item, index) => collect(item, `${path}[${index}]`, found));
  } else if (value && typeof value === "object") {
    collectKeys(value, path, found);
  }
}

/** What an unnamed key holds is counted under the object that holds the key. */
function collectKeys(value: object, path: string, found: UnpairedPrivateTags[]): void {
  const unnamed: UnpairedPrivateTags[] = [];
  for (const [key, item] of Object.entries(value)) {
    if (TEXT_FIELDS.has(key) && !FREE_KEYS.test(path)) collect(item, path ? `${path}.${key}` : key, found);
    else collect(item, path, unnamed);
  }
  const unclosed = unnamed.reduce((sum, tag) => sum + tag.unclosed, 0);
  if (unclosed > 0) found.push({ path, unclosed, stray: 0 });
}

/** The warning for the tags a write left unpaired; none when there are none. */
export function privateTagWarningsOf(
  found: readonly UnpairedPrivateTags[],
  write: "new" | "update" = "new",
): PrivateTagWarnings | undefined {
  const listed = found.filter((tag) => tag.unclosed + tag.stray > 0);
  const unclosed = listed.reduce((total, tag) => total + tag.unclosed, 0);
  const stray = listed.reduce((total, tag) => total + tag.stray, 0);
  if (unclosed + stray === 0) return undefined;
  return {
    fields: listed.slice(0, MAX_LISTED_FIELDS).map(({ path }) => path),
    unclosed,
    ...(stray > 0 ? { stray } : {}),
    message:
      write === "update"
        ? UPDATE_MESSAGE
        : stray === 0
          ? UNCLOSED_MESSAGE
          : unclosed === 0
            ? STRAY_MESSAGE
            : BOTH_MESSAGE,
  };
}

/**
 * The opening tags left in values written whole and new, read off the masked values: masking leaves no block in what
 * one write sent, so every opening tag still there has no closing tag. A closing tag alone is not reported here: a new
 * value has no earlier text it could have been meant to close.
 */
export function unclosedPrivateTags(masked: Readonly<Record<string, unknown>>): UnpairedPrivateTags[] {
  const found: UnpairedPrivateTags[] = [];
  collect(masked, "", found);
  return found;
}
