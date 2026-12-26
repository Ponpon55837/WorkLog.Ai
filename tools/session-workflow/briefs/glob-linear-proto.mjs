/*
 * 原型：分層可達（layered reachability）比對器，語法與 packages/core/src/applies-to.ts 相同。
 *   *  = [^/]*    ?  = [^/]    **  = .*（不含換行類字元）    段首的 **\/ = (?:.*\/)?
 * 樣式切成層 (gap, atom)：atom 是一段字面或 c 個連續的 ?，gap 是它前面的萬用字元。
 *   R(0) = {start}；R(i+1) = { s+|atom| : atom 出現在 s，且有 r ∈ R(i)、r <= s，path[r..s) 合乎 gap }
 *   相符 <=> 有 r ∈ R(層數)，path[r..end) 合乎最後的 gap
 * gap 走不走得到只比一個數：r >= lower[gap][s]，lower 由路徑算一次，所有樣式共用（見 readPath）。
 * 每層只由左到右走一次（字面用 KMP），成本 <= 常數 × (層數+1) × 路徑長 + 樣式長。
 * 剪枝：下一個 gap 能從較早的位置走到較晚的位置時，只留較早的，所以只有 * 的樣式是線性。
 */
const NONE = 0, SEG = 1, ANY = 2, FOLDERS = 3, ANY_SEG = 4;
const SLASH = 47;
export const work = { steps: 0 };

function failureOf(word) {
  const table = new Uint16Array(word.length);
  for (let index = 1, matched = 0; index < word.length; index += 1) {
    while (matched > 0 && word[matched] !== word[index]) matched = table[matched - 1];
    if (word[matched] === word[index]) matched += 1;
    table[index] = matched;
  }
  return table;
}

/** 相鄰的 gap 合成一個：** 接 * 只有在換行之後不能再有斜線；**\/ 接 ** 就是 **。 */
function joined(gap, next) {
  if (gap === NONE) return next;
  return next === SEG ? ANY_SEG : next;
}

/** 樣式 -> 固定的頭、固定的尾、中間各層。層數只由樣式決定。 */
export function compile(pattern) {
  const parts = [];
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index];
    if (char === "*" && pattern[index + 1] === "*") {
      const slash = pattern[index + 2] === "/";
      const folders = slash && (index === 0 || pattern[index - 1] === "/");
      parts.push({ gap: folders ? FOLDERS : slash ? SEG : ANY });
      index += folders ? 2 : 1;
    } else if (char === "*") parts.push({ gap: SEG });
    else if (char === "?") {
      if (parts.at(-1)?.ones) parts.at(-1).ones += 1;
      else parts.push({ ones: 1 });
    } else if (parts.at(-1)?.word) parts.at(-1).word += char;
    else parts.push({ word: char });
  }
  const prefix = parts[0]?.word ? parts.shift().word : "";
  const suffix = parts.at(-1)?.word ? parts.pop().word : "";
  const layers = [];
  let gap = NONE;
  let last;
  for (const part of parts) {
    if (part.gap) {
      gap = last === part.gap ? gap : joined(gap, part.gap);
      last = part.gap;
      continue;
    }
    const size = part.ones ?? part.word.length;
    const word = part.word && Uint16Array.from({ length: size }, (_, index) => part.word.charCodeAt(index));
    layers.push({ gap, size, word, failure: word && failureOf(word) });
    gap = last = NONE;
  }
  const minLength = prefix.length + suffix.length + layers.reduce((sum, { size }) => sum + size, 0);
  return { prefix, suffix, layers, tail: gap, minLength };
}

let codes = new Uint16Array(1025);
let from = new Int32Array(1025);
let to = new Int32Array(1025);
/** lower[gap][s]：能經由 gap 走到 s 的最小起點。每一列都不遞減。 */
const lower = Array.from({ length: 5 }, () => new Int32Array(1025));
let lastPath;

/**
 * NONE：s 本身；SEG：s 所在路徑段的開頭；ANY、FOLDERS：s 之前最後一個換行之後；
 * ANY_SEG：s 所在路徑段開頭之前最後一個換行之後。
 */
function readPath(path) {
  if (path === lastPath) return;
  lastPath = path;
  if (from.length <= path.length) {
    codes = new Uint16Array(2 * path.length);
    from = new Int32Array(2 * path.length);
    to = new Int32Array(2 * path.length);
    for (let gap = 0; gap < lower.length; gap += 1) lower[gap] = new Int32Array(2 * path.length);
  }
  let segment = 0, line = 0, lineOfSegment = 0;
  for (let at = 0; at <= path.length; at += 1) {
    lower[NONE][at] = at;
    lower[SEG][at] = segment;
    lower[ANY][at] = lower[FOLDERS][at] = line;
    lower[ANY_SEG][at] = lineOfSegment;
    const code = path.charCodeAt(at);
    codes[at] = code;
    if (code === SLASH) {
      segment = at + 1;
      lineOfSegment = line;
    } else if (code === 10 || code === 13 || code === 0x2028 || code === 0x2029) line = at + 1;
  }
}

/** 走一層：from 的前 count 個位置 -> to，回傳新的個數。 */
function walk(end, layer, next, count) {
  const { gap, size, word, failure } = layer;
  const least = lower[gap];
  const segment = lower[SEG];
  // 較早的位置涵蓋較晚的 <=> 它走得到較晚的那個；ANY_SEG 要用較嚴的 ANY，因為換行之後不能再有斜線。
  const covered = lower[next === ANY_SEG ? ANY : next];
  const first = from[0];
  const last = from[count - 1];
  const lastLine = lower[ANY][end];
  let held = 0, made = 0, matched = 0, at = first;
  for (; at < end; at += 1) {
    const code = codes[at];
    if (word === undefined) matched = code === SLASH ? 0 : matched < size ? matched + 1 : size;
    else {
      if (matched === size) matched = failure[matched - 1];
      while (matched > 0 && word[matched] !== code) matched = failure[matched - 1];
      if (word[matched] === code) matched += 1;
    }
    const start = at - size + 1;
    if (start < first) continue;
    if (least[start] > last) break;
    if (matched !== size) continue;
    while (held + 1 < count && from[held + 1] <= start) held += 1;
    if (from[held] < least[start] || (gap === FOLDERS && segment[start] !== start)) continue;
    const stop = at + 1;
    if (next === NONE || made === 0 || to[made - 1] < covered[stop]) {
      to[made] = stop;
      made += 1;
    }
    // 之後的位置都已被涵蓋：下一個 gap 跨得過斜線而且後面沒有換行，或這一層和下一層都留在同一段。
    if (next >= ANY ? lastLine <= stop : gap === SEG && next === SEG && held + 1 === count) break;
  }
  work.steps += Math.min(at + 1, end) - first;
  return made;
}

export function matches(glob, path) {
  const { prefix, suffix, layers, tail, minLength } = glob;
  if (path.length < minLength || !path.startsWith(prefix) || !path.endsWith(suffix)) return false;
  const end = path.length - suffix.length;
  readPath(path);
  from[0] = prefix.length;
  let count = 1;
  for (let index = 0; index < layers.length; index += 1) {
    count = walk(end, layers[index], index + 1 < layers.length ? layers[index + 1].gap : tail, count);
    if (count === 0) return false;
    const swap = from;
    from = to;
    to = swap;
  }
  // 最晚的位置離結尾最近，所以只看它。
  return from[count - 1] >= lower[tail][end] && (tail !== FOLDERS || lower[SEG][end] === end);
}
