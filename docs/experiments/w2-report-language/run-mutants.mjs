// Wrong versions of the prototype: every one must turn red. Exit code 1 when one stays green.
import * as prototype from "./render.mjs";
import { check } from "./check.mjs";
import { EVIDENCE_TEXT, RISK_TEXT, TEXT } from "./text.mjs";

/** Runs with one table entry replaced, then puts it back. */
const entry = (table, key, language, text) => () => {
  const before = table[key][language];
  table[key][language] = text;
  return { undo: () => (table[key][language] = before) };
};
const version = (changes) => () => ({ changes });
const exporting = (change) =>
  version({ exportReport: (input, options) => change(input, options, prototype.exportReport(input, options)) });
const markdownOnly = (change) =>
  exporting((input, options, text) => (options.format === "json" ? text : change(text, input, options)));
const english = (change) =>
  markdownOnly((text, input, options) => (options.language === "en-US" ? change(text, input, options) : text));

const MUTANTS = {
  "the renderer ignores the language (today's product)": version({
    exportReport: (input, options) => prototype.exportReport(input, { ...options, language: "zh-TW" }),
  }),
  "headings are translated, risks keep the stored wording": entry(RISK_TEXT, "failed", "en-US", RISK_TEXT.failed["zh-TW"]),
  "evidence keeps the stored wording": entry(
    EVIDENCE_TEXT,
    "changed-files",
    "en-US",
    EVIDENCE_TEXT["changed-files"]["zh-TW"],
  ),
  "English words with full-width brackets": entry(TEXT, "aside", "en-US", TEXT.aside["zh-TW"]),
  "the finished text is translated by search and replace": english((_text, input, options) =>
    prototype
      .exportReport(input, options)
      .replaceAll("週報", "Weekly")
      .replaceAll("期間摘要", "Period summary"),
  ),
  "a missing verification summary is found by its text": english((text) =>
    text.replaceAll("Agent 提供了 verification 狀態。", "The Agent gave a verification status."),
  ),
  "failed and not run are swapped in English": entry(TEXT, "failed", "en-US", () => "Not run"),
  "the search runs on the shown wording": version({
    searched: (evidence, query, language) =>
      prototype.searched(
        language === "en-US"
          ? evidence.map((item) => (item.kind === "changed-files" ? { ...item, detail: "files recorded" } : item))
          : evidence,
        query,
      ),
  }),
  "the JSON export is worded too": exporting((input, options, text) =>
    options.format === "json" && options.language === "en-US"
      ? `${JSON.stringify(prototype.inLanguage(input.report, input.risks, "en-US"), null, 2)}\n`
      : text,
  ),
  "dates follow the language": english((text) =>
    text.replace(/(\d{4})-(\d{2})-(\d{2})(?=[ ·)])/g, (_all, year, month, date) => `${month}/${date}/${year}`),
  ),
  "English leaves out how many records are not listed": english((text) => text.replace(/\n- \d+ more not listed/g, "")),
  "English leaves out the notice that data is cut": english((text) =>
    text.replace(/More than 200 Sessions match this period[^\n]*\n\n/, ""),
  ),
  "a risk counts the listed ids once, its sources as one": english((text) =>
    text.replace(/source Sessions: \d+/g, "source Sessions: 1"),
  ),
  "the source ids are gone in one language": english((text) => text.replace(/\n---\n[\s\S]*$/, "\n")),
  "the header wins over the request's own language": version({
    languageOf: ({ locale, header, ...rest }) => prototype.languageOf({ locale: header, header: locale, ...rest }),
  }),
  "an unknown language reads as English": version({
    languageOf: (asked) => (asked.locale && asked.locale !== "zh-TW" ? "en-US" : prototype.languageOf(asked)),
  }),
};

let green = 0;
for (const [name, make] of Object.entries(MUTANTS)) {
  const { changes = {}, undo } = make();
  const { wrong, reports } = check({ ...prototype, ...changes }, 2000);
  undo?.();
  if (!wrong) green += 1;
  console.log(`${wrong ? "red  " : "GREEN"} ${name}\n        ${wrong ? `after ${reports}: ${wrong}`.slice(0, 220) : ""}`);
}
const { wrong } = check(prototype, 500);
console.log(`${Object.keys(MUTANTS).length} wrong versions, ${green} not caught; the prototype itself: ${wrong ?? "0 differences"}`);
process.exitCode = green || wrong ? 1 : 0;
