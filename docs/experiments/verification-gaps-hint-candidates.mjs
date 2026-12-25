// Candidate rules for #528. None met every adoption criterion; see verification-gaps-hint.md.
const CLAUSE_END = /[。；;！？!?，,\n]|\.(?=\s|$)/;
const GAP =
  /未實?測(?![得量])|沒測|未執行|未驗證|沒有執行|\bnot (?:yet |been )?(?:run|tested|verified)\b|\buntested\b|\bwasn't (?:run|tested)\b/gi;
// A negation reaches only the marker it quantifies; a wider reach would silence "no device, so not tested".
const NEGATED_BEFORE =
  /(?:(?:沒有|無)尚?|\bno(?:ne of the)? (?:\w+ )?(?:(?:is|are|was|were) )?|(?<![\d.])0 ?(?:項|個)? ?)$/i;
const ZERO_AFTER = /^(?:項目)?[:：] ?0(?![\d.])/;
const RECHECKED =
  /(?<![待未])(?:補跑|重跑)|已補|(?<!needs a |will be )(?:\bre-?r[au]n\b|\blater (?:passed|verified)\b)/i;
const SCOPES = [
  /windows/i,
  /macos/i,
  /linux/i,
  /safari/i,
  /firefox/i,
  /chrome/i,
  /e2e/i,
  /實機|\bdevice\b/i,
  /單元|\bunit\b/i,
  /瀏覽器|\bbrowser/i,
];

// A gap stays open until a later re-check names its scope. `full` lets a re-check naming no scope close every
// earlier gap, `scoped` lets it close nothing, and `ab` ignores re-checks altogether.
export function hasOpenGap(text, variant) {
  let open = [];
  for (const clause of text.split(CLAUSE_END)) {
    const scopes = SCOPES.flatMap((pattern, index) => (pattern.test(clause) ? [index] : []));
    const rechecked = variant === "ab" ? undefined : RECHECKED.exec(clause)?.index;
    const gaps = [...clause.matchAll(GAP)]
      .filter(({ 0: marker, index }) => {
        return !NEGATED_BEFORE.test(clause.slice(0, index)) && !ZERO_AFTER.test(clause.slice(index + marker.length));
      })
      .map(({ index }) => index);
    const opened = scopes.length ? scopes : [-1];
    if (rechecked !== undefined) {
      if (gaps.some((index) => index < rechecked)) open.push(opened);
      open = scopes.length
        ? open.map((gap) => gap.filter((scope) => !scopes.includes(scope))).filter((gap) => gap.length)
        : variant === "full"
          ? []
          : open;
    }
    if (gaps.some((index) => rechecked === undefined || index > rechecked)) open.push(opened);
  }
  return open.length > 0;
}
