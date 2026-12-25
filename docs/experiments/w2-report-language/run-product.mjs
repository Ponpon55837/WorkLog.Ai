// node run-product.mjs [histories] [seed], after `pnpm build`: random histories written through the store's own methods.
//   1 the prototype's 繁體中文 is the product's, byte for byte, and so are the risks and evidence it derives from facts
//   2 the prototype's English satisfies the truth, on the same data
//   3 how often the product's own English export does (today: never)
// Exit code 1 when 1 or 2 fails.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WorkIntelligenceStore } from "../../../packages/storage/dist/index.js";
import { inLanguage, riskFacts, toMarkdown } from "./render.mjs";
import { judge } from "./truth.mjs";
import { random, words } from "./worlds.mjs";

const [histories = 100, seed = 1] = process.argv.slice(2).map(Number);
const scratch = mkdtempSync(join(tmpdir(), "report-language-"));
const HOUR = 3_600_000;
const NOON = Date.UTC(2030, 0, 10, 12);
const instant = (r) => new Date(NOON + (r.below(30 * 24) - 15 * 24) * HOUR).toISOString();
const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);

function history(index) {
  const r = random(seed * 7_919 + index);
  const store = new WorkIntelligenceStore(":memory:");
  const projects = [0, 1].map((number) => {
    const root = join(scratch, `${index}-${number}`);
    mkdirSync(root);
    const { id } = store.addProject(words(r), root);
    store.updateProject(id, { status: "tracked" });
    return { id, root };
  });
  const saved = [];
  for (let step = 0; step < 1 + r.below(16); step += 1) {
    if (saved.length && r.chance(0.2)) {
      const sessionId = r.pick(saved);
      if (r.chance(0.5)) store.setSessionVoid({ sessionId, voided: r.chance(0.7), reason: "Fictional" });
      else store.updateSessionMetadata({ sessionId, changedFiles: ["src/late.ts"], changedFilesMode: "replace" });
      continue;
    }
    const status = r.pick([undefined, "passed", "passed", "failed", "not_run", "in_progress"]);
    const completedAt = instant(r);
    const result = store.finalizeSession({
      projectRoot: r.pick(projects).root,
      idempotencyKey: `step-${step}`,
      title: words(r),
      summary: words(r),
      completedAt,
      ...(r.chance(0.4) ? { startedAt: new Date(Date.parse(completedAt) - r.below(200) * HOUR).toISOString() } : {}),
      changedFiles: Array.from({ length: r.pick([0, 1, 4, 22]) }, (_, file) => `src/file_${file}.ts`),
      ...(status
        ? {
            verification: {
              status,
              ...(r.chance(0.5) ? { summary: words(r) } : {}),
              ...(status === "passed" && r.chance(0.5) ? { gaps: [words(r), words(r)] } : {}),
            },
          }
        : {}),
      ...(r.chance(0.4) ? { handoffContent: "# Closing\n\nFictional." } : {}),
      events: Array.from({ length: r.below(3) }, () => ({ type: r.pick(["note", "closing"]), summary: words(r) })),
    });
    if (result.outcome === "finalized") saved.push(result.session.id);
  }
  if (r.chance(0.1)) store.updateProject(projects[1].id, { status: "paused" });
  return { r, store, projects };
}

const seen = { exports: 0, filtered: 0, empty: 0, risks: 0, evidence: 0, productEnglish: 0 };
let wrong;
const started = Date.now();
for (let index = 0; index < histories && !wrong; index += 1) {
  const { r, store, projects } = history(index);
  for (const period of ["day", "week", "month", "year"]) {
    const filter = r.pick([{}, {}, { evidenceKind: "verification" }, { evidenceQuery: "src/" }, { evidenceQuery: "snapshot" }]);
    const scope = { period, date: "2030-01-10", timeZone: "UTC", ...(r.chance(0.3) ? { projectId: projects[0].id } : {}) };
    const read = (language, format, extra) => store.exportReport({ ...scope, ...extra, language, format });
    const whole = read("zh-TW", "json", {}).report;
    const handoffs = new Set(whole.evidence.filter((item) => item.kind === "handoff").map((item) => item.sessionId));
    const zh = read("zh-TW", "markdown", filter);
    const en = read("en-US", "markdown", filter);
    const risks = riskFacts(zh.report.sessions, handoffs);
    const derived = inLanguage(zh.report, risks, "zh-TW");
    const filtered = Object.keys(filter).length > 0;
    // The filter's note is product text already in both languages: it is taken from the product's own export.
    const noteOf = (content) => (filtered ? /\n(已依.*|Filtered by .*)\n/.exec(content)[1] : undefined);
    const fail = (why) => (wrong ??= `history ${index}, ${period}, ${JSON.stringify(filter)}: ${why}`);
    if (!same(derived.risks, zh.report.risks)) fail("the derived risks are not the product's");
    if (!same(derived.evidence, zh.report.evidence)) fail("the derived evidence is not the product's");
    if (!same({ ...en.report, periodSummary: "" }, { ...zh.report, periodSummary: "" })) fail("the data differ by language");
    if (toMarkdown(zh.report, risks, "zh-TW", { note: noteOf(zh.content) }) !== zh.content) fail("繁體中文 changed");
    const hasHandoff = (id) => handoffs.has(id);
    for (const [language, answer] of [
      ["zh-TW", zh],
      ["en-US", en],
    ]) {
      const note = noteOf(answer.content);
      const problem = judge(toMarkdown(answer.report, risks, language, { note }), answer.report, hasHandoff, language, note);
      if (problem) fail(`${language}, ${problem}`);
    }
    if (!judge(en.content, en.report, hasHandoff, "en-US", noteOf(en.content))) seen.productEnglish += 1;
    seen.exports += 1;
    seen.filtered += filtered;
    seen.empty += zh.report.sessions.length === 0;
    seen.risks += zh.report.risks.length;
    seen.evidence += zh.report.evidence.length;
  }
  store.close();
}
rmSync(scratch, { recursive: true, force: true });
console.log(`${wrong ? "RED" : "GREEN"} ${histories} histories, ${JSON.stringify(seen)}, ${Date.now() - started} ms: ${wrong ?? "0 differences"}`);
console.log(`The product's own English export satisfies the truth in ${seen.productEnglish} of ${seen.exports} exports.`);
process.exitCode = wrong ? 1 : 0;
