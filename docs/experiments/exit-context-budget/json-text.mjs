// Text measured as JSON writes it. JSON.stringify writes a UTF-16 unit as 1, 2 or 6 characters, and a surrogate pair as
// its 2 units, but a lone surrogate as 6: so the width of a prefix is monotonic over code points and not over units.

/** The characters between the quotes of a text's JSON. */
export const widthOf = (text) => JSON.stringify(text).length - 2;

export const ELLIPSIS = "…";

/** The longest prefix of whole code points for which `fits(units, width)` holds: O(length of the prefix). */
function prefixWhile(text, fits) {
  let units = 0;
  let width = 0;
  for (const point of text) {
    const nextWidth = width + widthOf(point);
    if (!fits(units + point.length, nextWidth)) break;
    units += point.length;
    width = nextWidth;
  }
  return text.slice(0, units);
}

const cut = (text, whole, fits) => (whole ? { text, cut: false } : { text: prefixWhile(text, fits) + ELLIPSIS, cut: true });

/** At most `limit` JSON characters, the ellipsis of a cut included. Needs `limit >= 1` when the text is longer. */
export const cutToWidth = (text, limit) =>
  cut(text, text.length <= limit && widthOf(text) <= limit, (_units, width) => width <= limit - 1);

/** At most `limit` UTF-16 units, the ellipsis of a cut included: up to 6 * limit JSON characters. */
export const cutToUnits = (text, limit) => cut(text, text.length <= limit, (units) => units <= limit - 1);

/** Whether `shown` is the stored text, or a prefix of whole code points of it, with or without an ellipsis. */
export function isCutOf(shown, stored) {
  if (shown === stored) return true;
  const kept = [shown, shown.endsWith(ELLIPSIS) ? shown.slice(0, -1) : shown].find((text) => stored.startsWith(text));
  if (kept === undefined) return false;
  const [last, next] = [stored.charCodeAt(kept.length - 1), stored.charCodeAt(kept.length)];
  return !(last >= 0xd800 && last <= 0xdbff && next >= 0xdc00 && next <= 0xdfff);
}
