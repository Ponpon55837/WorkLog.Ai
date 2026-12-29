export interface TextDifference {
  /** Same on both sides, in front of and behind what differs. */
  before: string;
  after: string;
  local: string;
  file: string;
}

/**
 * What is left of both texts without their longest common prefix and, of the rest, their longest common suffix: two
 * pointers, O(length). Counted in code points, so no character is cut in half.
 */
export function textDifference(localText: string, fileText: string): TextDifference {
  const local = Array.from(localText);
  const file = Array.from(fileText);
  const shorter = Math.min(local.length, file.length);
  let start = 0;
  while (start < shorter && local[start] === file[start]) start += 1;
  let end = 0;
  while (end < shorter - start && local[local.length - 1 - end] === file[file.length - 1 - end]) end += 1;
  return {
    before: local.slice(0, start).join(""),
    after: local.slice(local.length - end).join(""),
    local: local.slice(start, local.length - end).join(""),
    file: file.slice(start, file.length - end).join(""),
  };
}
