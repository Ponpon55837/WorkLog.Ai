// The truth, with no import from the prototype or the product. A user's words carry marks (U+E000…U+E001), so what is
// left of a line once they, the ids and the paths are taken out is the program's own text.
//
//   facts(markdown(report, zh-TW)) = facts(markdown(report, en-US)) = expected(report)     line by line
//   own words(markdown(report, en-US)) hold no Han character and no full-width punctuation
//   words(line, L) = the wording MEANS[key][L] asks for
const TOKEN = /\uE000[^\uE001]*\uE001/g;
const STAMP = /\d{4}-\d{2}-\d{2}(?:T[\d:.]+Z)?|\d{2}:\d{2}/g;
const CJK = /[\u2E80-\u9FFF\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFFEF]/;

export const mark = (text) => `\uE000${text}\uE001`;
const plain = (text) => String(text).replace(/\s+/g, " ").trim();

const unescape = (line) =>
  line
    .replace(/\\([\\`*_{}[\]()#+!|\-=~])/g, "$1")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");

/** One line as its shape, its facts and the program's own words. */
function read(line, known) {
  const shape = /^(#{1,3} |- |\| |---$)/.exec(line)?.[1].trim() ?? "text";
  let rest = unescape(shape === "text" || shape === "---" ? line : line.slice(shape.length + 1));
  const facts = [];
  const take = (pattern) => {
    rest = rest.replace(pattern, (found) => {
      facts.push(found);
      return " ";
    });
  };
  take(TOKEN);
  for (const value of known) {
    while (rest.includes(value)) {
      facts.push(value);
      rest = rest.replace(value, " ");
    }
  }
  take(STAMP);
  take(/[+-]?\d+/g);
  return { shape, facts: facts.sort(), own: rest };
}

/** What each line must say. The words are the least that tells one meaning from its neighbours. */
const MEANS = {
  title: [/工作報告/, /work report/i],
  day: [/日報/, /daily/i],
  week: [/週報/, /weekly/i],
  month: [/月報/, /monthly/i],
  quarter: [/季報/, /quarterly/i],
  year: [/年報/, /yearly/i],
  custom: [/自訂/, /custom/i],
  previous: [/上一期/, /previous/i],
  all: [/所有/, /all/i],
  zone: [/時區/, /time zone/i],
  currentCut: [/本期.*超過.*未納入報告/, /this period.*report leaves/i],
  previousCut: [/比較期間.*超過.*未納入比較/, /previous period.*comparison leaves/i],
  listed: [/顯示.*共/, /shown/i],
  passed: [/Passed\s*\|/, /passed\s*\|/i],
  partly: [/Passed（部分驗證）/, /partially verified/i],
  failed: [/Failed/, /failed/i],
  notRun: [/Not run/, /not run/i],
  notSupplied: [/Not supplied/, /not reported/i],
  "risk not_supplied": [/尚未回報/, /not reported.*no structured/i],
  "risk not_run": [/未執行/, /not run.*was not run/i],
  "risk failed": [/失敗/, /failed.*check the verification events/i],
  "risk gaps": [/部分驗證/, /partially.*not verified/i],
  "risk no_handoff": [/Handoff snapshot 未保存/, /handoff snapshot not saved/i],
  "risk no_files": [/變更檔案/, /changed files metadata.*working tree/i],
  more: [/另有.*未列出/, /more not listed/i],
  startedEarlier: [/更早開始/, /started earlier/i],
  continuedLater: [/之後才完成/, /completed later/i],
  updatedInPeriod: [/更早完成/, /completed earlier/i],
  "evidence handoff": [/Handoff snapshot.*已保存/, /handoff snapshot.*saved/i],
  "evidence passed": [/Verification Passed/, /verification: passed/i],
  "evidence failed": [/Verification Failed/, /verification: failed/i],
  "evidence in_progress": [/Verification 進行中/, /verification: in progress/i],
  "evidence not_run": [/Verification 未執行/, /verification: not run/i],
  "evidence files": [/不等同 Git commit/, /not the same as a git commit/i],
  "evidence event": [/event/, /event/],
  sources: [/來源 Session IDs/, /source session ids/i],
  none: [/無/, /none/i],
  note: [/篩選/, /filtered/i],
};

/** The lines a report must have, from its data alone. */
export function expected(report, hasHandoff, note) {
  const lines = [];
  const add = (shape, facts = [], ...means) => lines.push({ shape, facts: facts.map(String).sort(), means });
  const signed = (value) => (value > 0 ? `+${value}` : `${value}`);
  const { sessions, totals, comparison } = report;
  add("#", [], "title");
  add("-", [], report.period);
  add("-", [report.range.from, report.range.to]);
  add("-", [report.previousRange.from, report.previousRange.to], "previous");
  if (report.project) add("-", [report.project.name]);
  else add("-", [], "all");
  add("-", [report.timezone], "zone");
  const { currentPeriod, previousPeriod } = report.sessionTruncation;
  if (currentPeriod || previousPeriod) {
    add("##");
    if (currentPeriod) add("text", [200], "currentCut");
    if (previousPeriod) add("text", [200], "previousCut");
    if (currentPeriod) add("text", [sessions.length, totals.sessions], "listed");
    add("text");
  }
  add("##");
  lines.push({ shape: "text", summary: true });
  add("##", [], "previous");
  add("|", [], "previous");
  add("|");
  for (const key of ["sessions", "events", "changedFiles"])
    add("|", [comparison[key].current, comparison[key].previous, signed(comparison[key].delta)]);
  add("text", [20]);
  add("##");
  for (const s of sessions) add("-", [s.title, s.summary, s.completedAt.slice(0, 10), s.projectName].filter(Boolean));
  if (!sessions.length) add("text");
  add("##");
  add("|");
  add("|");
  add("|", [totals.verification.passed], "passed");
  if (totals.passedWithGaps) add("|", [totals.passedWithGaps], "partly");
  add("|", [totals.verification.failed], "failed");
  add("|", [totals.verification.not_run], "notRun");
  add("|", [totals.verification.not_supplied], "notSupplied");
  add("##");
  const risks = [
    ["not_supplied", (s) => !s.verification],
    ["not_run", (s) => s.verification?.status === "not_run"],
    ["failed", (s) => s.verification?.status === "failed"],
    ["gaps", (s) => s.verification?.status === "passed" && s.verification.gaps?.length],
    ["no_handoff", (s) => !hasHandoff(s.id)],
    ["no_files", (s) => !s.changedFiles.length],
  ].map(([code, holds]) => [code, sessions.filter(holds).length]);
  for (const [code, count] of risks) if (count) add("-", [count, count], `risk ${code}`);
  if (risks.every(([, count]) => !count)) add("text");
  add("##");
  for (const d of report.decisions) add("-", [d.summary, d.sessionTitle, d.occurredAt]);
  if (!report.decisions.length) add("text");
  const { inProgress, spanning } = report;
  if (inProgress.total) {
    add("##");
    add("text");
    for (const s of inProgress.sessions) add("-", [s.title, s.startedAt, s.updatedAt].filter(Boolean));
    if (inProgress.total > inProgress.sessions.length)
      add("-", [inProgress.total - inProgress.sessions.length], "more");
  }
  const groups = ["startedEarlier", "continuedLater", "updatedInPeriod"].filter((key) => spanning[key].length);
  if (groups.length) {
    add("##");
    add("text");
    for (const key of groups) {
      add("###", [], key);
      for (const s of spanning[key]) add("-", [s.title, s.startedAt, s.completedAt, s.updatedAt].filter(Boolean));
    }
  }
  add("##");
  add("|");
  add("|");
  for (const t of report.trends) add("|", [t.date, t.sessions, t.events]);
  if (report.timeSlots.length) {
    add("##");
    add("|");
    add("|");
    const two = (value) => String(value).padStart(2, "0");
    for (const s of report.timeSlots)
      add("|", [`${two(s.startHour)}:00`, `${two(s.startHour + 3)}:59`, s.sessions, s.events]);
  }
  add("##");
  if (report.projects.length) {
    add("|");
    add("|");
    for (const p of report.projects) add("|", [p.projectName, p.sessionCount, p.eventCount, p.sourceSessionIds.length]);
  } else add("text");
  add("##");
  if (note) add("text", [report.evidence.length], "note");
  const byId = new Map(sessions.map((s) => [s.id, s]));
  for (const e of report.evidence) {
    const { verification, changedFiles } = byId.get(e.sessionId);
    const facts = [e.sessionTitle, ...(e.reference ? [e.reference] : [])];
    if (e.kind === "handoff") add("-", facts, "evidence handoff");
    else if (e.kind === "verification")
      add(
        "-",
        [
          ...facts,
          ...(verification.summary ? [verification.summary] : []),
          ...(verification.gaps?.length ? [verification.gaps.length] : []),
        ],
        `evidence ${verification.status}`,
      );
    else if (e.kind === "changed-files") add("-", [...facts, changedFiles.length], "evidence files");
    else if (e.kind === "event") add("-", [...facts, e.detail], "evidence event");
    else add("-", [...facts, e.detail]);
  }
  if (!report.evidence.length) add("text");
  add("---");
  add("text", report.sourceSessionIds, "sources", ...(report.sourceSessionIds.length ? [] : ["none"]));
  return lines;
}

/** The first line that is not what it must be, or undefined. */
export function judge(markdown, report, hasHandoff, language, note) {
  const known = [
    ...report.sourceSessionIds,
    ...report.evidence.map((item) => item.reference).filter((value) => value && !value.includes("\uE000")),
    report.timezone,
  ].sort((a, b) => b.length - a.length);
  const lines = markdown.split("\n").filter((line) => line !== "");
  const wanted = expected(report, hasHandoff, note);
  const column = language === "zh-TW" ? 0 : 1;
  for (let index = 0; index < Math.max(lines.length, wanted.length); index += 1) {
    const want = wanted[index];
    if (!want || lines[index] === undefined) return `line ${index + 1}: ${lines[index] ?? "missing"}`;
    const got = read(lines[index], known);
    const problem = (why) => `line ${index + 1}, ${why}: ${lines[index]}`;
    if (got.shape !== want.shape) return problem(`shape ${got.shape} for ${want.shape}`);
    if (language === "en-US" && CJK.test(got.own)) return problem("the program's words are not English");
    if (want.summary) {
      if (plain(lines[index]) !== plain(report.periodSummary)) return problem("not the period summary");
      continue;
    }
    if (JSON.stringify(got.facts) !== JSON.stringify(want.facts.map(plain).sort()))
      return problem(`facts ${got.facts} for ${want.facts}`);
    for (const key of want.means) if (!MEANS[key][column].test(got.own)) return problem(`does not say "${key}"`);
  }
  return undefined;
}

/** The language of an answer: the first of the four that names one the product has. */
export function languageTruth({ locale, header, recorded, system }) {
  if (locale === "zh-TW" || locale === "en-US") return locale;
  if (header === "zh-TW" || header === "en-US") return header;
  return recorded === "zh-TW" || recorded === "en-US" ? recorded : system;
}
