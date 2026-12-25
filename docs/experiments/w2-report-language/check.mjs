// One implementation against the truth: every random report in both languages, then every way to name a language.
import { expected, judge, languageTruth } from "./truth.mjs";
import { randomReport } from "./worlds.mjs";

const references = (report) => report.evidence.map((item) => `${item.sessionId} ${item.kind} ${item.reference}`);

export function check(implementation, count, seed = 1) {
  const { exportReport, languageOf, riskFacts, searched } = implementation;
  let lines = 0;
  for (let index = 0; index < count; index += 1) {
    const { report, snapshots, query } = randomReport(seed * 1_000_003 + index);
    const kept = query ? { ...report, evidence: searched(report.evidence, query, "zh-TW") } : report;
    const before = `${JSON.stringify(kept, null, 2)}\n`;
    const input = { report, risks: riskFacts(report.sessions, snapshots) };
    for (const language of ["zh-TW", "en-US"]) {
      const markdown = exportReport(input, { language, format: "markdown", query });
      const wrong = judge(markdown, kept, (id) => snapshots.has(id), language);
      if (wrong) return { wrong: `report ${index}, ${language}, ${wrong}`, reports: index + 1, lines };
      lines += expected(kept, (id) => snapshots.has(id)).length;
      if (exportReport(input, { language, format: "json", query }) !== before)
        return { wrong: `report ${index}, ${language}: the JSON export changed`, reports: index + 1, lines };
      const listed = searched(report.evidence, query ?? "", language);
      if (JSON.stringify(references({ evidence: listed })) !== JSON.stringify(references(kept)))
        return { wrong: `report ${index}, ${language}: the search keeps other evidence`, reports: index + 1, lines };
    }
  }
  for (const locale of ["zh-TW", "en-US", "fr", undefined])
    for (const header of ["zh-TW", "en-US", "fr", undefined])
      for (const recorded of ["zh-TW", "en-US", undefined])
        for (const system of ["zh-TW", "en-US"]) {
          const asked = { locale, header, recorded, system };
          if (languageOf(asked) !== languageTruth(asked))
            return { wrong: `language of ${JSON.stringify(asked)}`, reports: count, lines };
        }
  return { reports: count, lines };
}
