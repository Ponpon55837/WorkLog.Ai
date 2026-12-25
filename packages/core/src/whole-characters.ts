/** `value.slice(start, end)` that never keeps half of a surrogate pair: a pair across either cut is left out. */
export function sliceWholeCharacters(value: string, start: number, end = value.length): string {
  const splits = (at: number) =>
    (value.charCodeAt(at) & 0xfc00) === 0xdc00 && (value.charCodeAt(at - 1) & 0xfc00) === 0xd800;
  return value.slice(splits(start) ? start + 1 : start, splits(end) ? end - 1 : end);
}
