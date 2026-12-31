interface DifferencePiece {
  text: string;
  differs: boolean;
}

export interface TextDifference {
  /** The same words on both sides, in front of and behind the first and last that differ. */
  before: string;
  after: string;
  /** What stands between them on each side, cut where `differs` changes. */
  local: DifferencePiece[];
  file: DifferencePiece[];
}

/**
 * The search takes O((N + M) · D) steps and keeps D² / 2 numbers, for N and M words and D edits. D is held to
 * min(MAX_EDITS, MAX_STEPS / (N + M)): at most 20 million steps and half a million numbers, some tens of milliseconds
 * however long the texts are. Past it everything between the common ends counts as different.
 */
const MAX_EDITS = 1_000;
const MAX_STEPS = 20_000_000;

const segmenter = new Intl.Segmenter("zh", { granularity: "word" });

const wordsOf = (text: string): string[] => Array.from(segmenter.segment(text), ({ segment }) => segment);

/**
 * The words both lists keep under a shortest edit script (Myers 1986, greedy forward search), as marks over each
 * list; `undefined` when the script is longer than `limit`.
 */
function keptWords(a: readonly string[], b: readonly string[], limit: number): [boolean[], boolean[]] | undefined {
  // furthest[zero + k]: how far into `a` the best path on diagonal k = x - y has come.
  const zero = limit + 1;
  const furthest = new Int32Array(2 * limit + 3);
  const trace: Int32Array[] = [];
  for (let edits = 0; edits <= limit; edits += 1) {
    trace.push(furthest.slice(zero - edits - 1, zero + edits + 2));
    for (let k = -edits; k <= edits; k += 2) {
      const down = k === -edits || (k !== edits && furthest[zero + k - 1]! < furthest[zero + k + 1]!);
      let x = down ? furthest[zero + k + 1]! : furthest[zero + k - 1]! + 1;
      while (x < a.length && x - k < b.length && a[x] === b[x - k]) x += 1;
      furthest[zero + k] = x;
      if (x >= a.length && x - k >= b.length) return walkedBack(trace, a.length, b.length);
    }
  }
  return undefined;
}

/** Follows the search back from the end and marks the words of every diagonal run. */
function walkedBack(trace: readonly Int32Array[], n: number, m: number): [boolean[], boolean[]] {
  const kept: [boolean[], boolean[]] = [new Array<boolean>(n).fill(false), new Array<boolean>(m).fill(false)];
  let x = n;
  let y = m;
  for (let edits = trace.length - 1; edits >= 0; edits -= 1) {
    const furthest = trace[edits]!;
    const at = (k: number) => furthest[k + edits + 1]!;
    const k = x - y;
    const down = k === -edits || (k !== edits && at(k - 1) < at(k + 1));
    const fromK = down ? k + 1 : k - 1;
    const fromX = at(fromK);
    const runStart = down ? fromX : fromX + 1;
    while (x > runStart) {
      x -= 1;
      y -= 1;
      kept[0][x] = true;
      kept[1][y] = true;
    }
    x = fromX;
    y = fromX - fromK;
  }
  return kept;
}

/** Joins neighbouring words that are alike in being kept or not. */
function piecesOf(words: readonly string[], kept: readonly boolean[]): DifferencePiece[] {
  const pieces: DifferencePiece[] = [];
  words.forEach((word, index) => {
    const differs = !kept[index];
    const last = pieces.at(-1);
    if (last && last.differs === differs) last.text += word;
    else pieces.push({ text: word, differs });
  });
  return pieces;
}

/**
 * The words of both texts that are not part of their longest common subsequence. The common words at both ends are
 * set aside first, so the search only covers what lies between them.
 */
export function textDifference(localText: string, fileText: string): TextDifference {
  const local = wordsOf(localText);
  const file = wordsOf(fileText);
  const shorter = Math.min(local.length, file.length);
  let start = 0;
  while (start < shorter && local[start] === file[start]) start += 1;
  let end = 0;
  while (end < shorter - start && local[local.length - 1 - end] === file[file.length - 1 - end]) end += 1;
  const ofLocal = local.slice(start, local.length - end);
  const ofFile = file.slice(start, file.length - end);
  const limit = Math.min(MAX_EDITS, Math.floor(MAX_STEPS / Math.max(1, ofLocal.length + ofFile.length)));
  const [keptLocal, keptFile] = keptWords(ofLocal, ofFile, limit) ?? [[], []];
  return {
    before: local.slice(0, start).join(""),
    after: local.slice(local.length - end).join(""),
    local: piecesOf(ofLocal, keptLocal),
    file: piecesOf(ofFile, keptFile),
  };
}
