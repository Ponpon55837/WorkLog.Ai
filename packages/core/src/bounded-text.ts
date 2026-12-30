// Text that enters an error message from outside. A response's size must not depend on the input's size, so a caller's
// string reaches a message only through `boundedText`, and no message is longer than `boundedMessage` allows.

/** Units of a caller's name or value that one error message may quote. */
export const BOUNDED_TEXT_UNITS = 64;

/** Units of one whole error message: a floor under the rules that word a message, not the size they aim at. */
export const BOUNDED_MESSAGE_UNITS = 8_192;

// Control characters (U+0000–001F, 007F–009F) and unpaired surrogates. With the `u` flag a paired surrogate is one code
// point, so only a lone one (or one the cut left behind) matches.
const UNSAFE = /[\p{Cc}\p{Cs}]/gu;
const UNSAFE_BUT_NEWLINE = /(?!\n)[\p{Cc}\p{Cs}]/gu;

/**
 * The only way a caller's string may enter an error message: its first 64 UTF-16 units with each control character and
 * unpaired surrogate replaced by U+FFFD, then "…" if it was longer. Cut first, then replace, so the cost is O(64)
 * whatever the input's length, and a surrogate pair cut in the middle is replaced by the same rule.
 *
 * The output holds only characters whose serialized size is known, so its size in bytes is at most `s·64 + 3` (the 64
 * units and the "…", which is 3 bytes in UTF-8): s is set by how many times the text is JSON-escaped on its way out.
 * s = 3 after one layer (a BMP character is 3 bytes, a quote or backslash 2), as in a REST answer or an MCP
 * `structuredContent`; s = 4 after two (a quote or backslash is 4 bytes), as in the JSON text of an MCP `content` item,
 * or in a message that already wrapped the value in `JSON.stringify` (the import summary) before the answer is
 * serialized. Applying it twice changes nothing.
 */
export function boundedText(text: string): string {
  const longer = text.length > BOUNDED_TEXT_UNITS;
  return (longer ? text.slice(0, BOUNDED_TEXT_UNITS) : text).replace(UNSAFE, "\uFFFD") + (longer ? "…" : "");
}

/**
 * One whole message: at most 8,192 units (the first 8,191 and "…" when longer), control characters other than the
 * newline and unpaired surrogates replaced by U+FFFD. Applying it twice changes nothing, so a message may pass it again
 * (a worker's error is rebuilt on the other side). The rules that word a message give the tight bound; this only keeps
 * a message nobody bounded from following its input.
 */
export function boundedMessage(text: string): string {
  const longer = text.length > BOUNDED_MESSAGE_UNITS;
  return (
    (longer ? text.slice(0, BOUNDED_MESSAGE_UNITS - 1) : text).replace(UNSAFE_BUT_NEWLINE, "\uFFFD") +
    (longer ? "…" : "")
  );
}

const LISTED_IDS = 20;

const LISTED_IDS_TEXT = {
  "zh-TW": { separator: "、", total: (count: number) => `…（共 ${count} 個）` },
  "en-US": { separator: ", ", total: (count: number) => `… (${count} in all)` },
};

/** Ids named in one message: the first 20, and how many there are when there are more. */
export function listedIds(ids: readonly string[], language: keyof typeof LISTED_IDS_TEXT = "zh-TW"): string {
  const { separator, total } = LISTED_IDS_TEXT[language];
  const shown = ids.slice(0, LISTED_IDS).map(boundedText).join(separator);
  return ids.length > LISTED_IDS ? `${shown}${total(ids.length)}` : shown;
}
