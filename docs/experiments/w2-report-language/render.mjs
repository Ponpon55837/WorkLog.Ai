// The prototype. The report keeps its text as it is today (繁體中文, what the JSON export, MCP and the evidence search
// read); only the Markdown reads it through `inLanguage`:
//
//   markdown(report, L) = lines(TEXT[L], inLanguage(report, risks, L))
//   inLanguage(report, risks, "zh-TW") = report
import { EVIDENCE_TEXT, RISK_TEXT, TEXT } from "./text.mjs";

const inline = (value) =>
  String(value ?? "—")
    .replace(/\r?\n/g, " ")
    .trim()
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replace(/[\\`*_{}[\]()#+!|]/g, "\\$&")
    .replace(/(^|\n)([-=~])/g, "$1\\$2");

const LANGUAGES = ["zh-TW", "en-US"];

/** As the REST server resolves it today: the request's own, its header, the recorded one, the system's. */
export const languageOf = ({ locale, header, recorded, system }) =>
  [locale, header, recorded].find((value) => LANGUAGES.includes(value)) ?? system;

/** The data risks of the listed Sessions, in the order the report gives them. */
export function riskFacts(sessions, snapshotIds) {
  const of = (code, holds) => ({ code, sourceSessionIds: sessions.filter(holds).map((session) => session.id) });
  const status = (session) => session.verification?.status ?? "not_supplied";
  return [
    of("not_supplied", (s) => status(s) === "not_supplied"),
    of("not_run", (s) => status(s) === "not_run"),
    of("failed", (s) => status(s) === "failed"),
    of("gaps", (s) => status(s) === "passed" && s.verification.gaps?.length > 0),
    of("no_handoff", (s) => !snapshotIds.has(s.id)),
    of("no_files", (s) => s.changedFiles.length === 0),
  ].filter((risk) => risk.sourceSessionIds.length > 0);
}

export function riskIn({ code, sourceSessionIds }, language) {
  const [label, detail] = RISK_TEXT[code][language](sourceSessionIds.length);
  return { kind: RISK_TEXT[code].kind, label, detail, sourceSessionIds };
}

export function evidenceIn(item, session, language) {
  const text = EVIDENCE_TEXT[item.kind]?.[language];
  if (!text) return item;
  const [label, detail] = text(session);
  return { ...item, label, detail };
}

/** The report with its risks and evidence worded in `language`, from facts and never from their text. */
export function inLanguage(report, risks, language) {
  const sessions = new Map(report.sessions.map((session) => [session.id, session]));
  return {
    ...report,
    risks: risks.map((risk) => riskIn(risk, language)),
    evidence: report.evidence.map((item) => evidenceIn(item, sessions.get(item.sessionId), language)),
  };
}

/** The only place that decides whether a copied report names its sources by id: [] leaves them out. */
export const sourceIdLines = (ids, t, omit) => (omit ? [] : ["---", "", t("sourceIds", { ids })]);

export function toMarkdown(report, risks, language, { note, omitSourceIds = false } = {}) {
  const t = (key, params) => TEXT[key][language](params);
  const shown = inLanguage(report, risks, language);
  const aside = (text) => t("aside", { text });
  const heading = (key) => [`## ${t(key)}`, ""];
  const table = (columns, rows) => [
    `| ${columns.join(" | ")} |`,
    `| ${["---", ...columns.slice(1).map(() => "---:")].join(" | ")} |`,
    ...rows.map((row) => `| ${row.join(" | ")} |`),
  ];
  const orElse = (items, empty, line) => [...(items.length ? items.map(line) : [t(empty)]), ""];
  const change = (key, { current, previous, delta }) => [t(key), current, previous, delta > 0 ? `+${delta}` : delta];
  const when = (item, withCompleted) =>
    aside(
      t("times", {
        parts: [
          ...(item.startedAt ? [t("started", { at: item.startedAt })] : []),
          ...(withCompleted ? [t("completed", { at: item.completedAt })] : []),
          t("updated", { at: item.updatedAt }),
        ],
      }),
    );
  const calendar = new Intl.DateTimeFormat("en-CA", { timeZone: report.timezone, dateStyle: "short" });
  const day = (instant) => calendar.format(new Date(instant));

  const lines = [
    `# ${t("title")}`,
    "",
    `- ${t("reportType", { value: t("period", report) })}`,
    `- ${t("range", report.range)}`,
    `- ${t("previousRange", report.previousRange)}`,
    `- ${t("scope", { value: inline(report.project?.name ?? t("allProjects")) })}`,
    `- ${t("timeZone", { value: report.timezone })}`,
    "",
  ];
  const { currentPeriod, previousPeriod } = report.sessionTruncation;
  if (currentPeriod || previousPeriod) {
    lines.push(...heading("coverageHeading"));
    if (currentPeriod) lines.push(t("currentCut"), "");
    if (previousPeriod) lines.push(t("previousCut"), "");
    if (currentPeriod) lines.push(t("listed", { shown: report.sessions.length, total: report.totals.sessions }), "");
    lines.push(t("coverageRule"), "");
  }
  lines.push(...heading("summaryHeading"), report.periodSummary, "", ...heading("comparisonHeading"));
  lines.push(
    ...table(
      t("comparisonColumns"),
      ["sessions", "events", "changedFiles"].map((key) => change(key, report.comparison[key])),
    ),
    "",
    t("oversizedRule"),
    "",
    ...heading("completedHeading"),
    ...orElse(report.sessions, "noCompleted", (session) => {
      const project = session.projectName ? ` · ${inline(session.projectName)}` : "";
      return `- **${inline(session.title)}** — ${inline(session.summary)}${aside(day(session.completedAt) + project)}`;
    }),
  );
  const { verification, passedWithGaps } = report.totals;
  lines.push(
    ...heading("verificationHeading"),
    ...table(t("verificationColumns"), [
      [t("passed"), verification.passed],
      ...(passedWithGaps > 0 ? [[t("passedWithGaps"), passedWithGaps]] : []),
      [t("failed"), verification.failed],
      [t("notRun"), verification.not_run],
      [t("notSupplied"), verification.not_supplied],
    ]),
    "",
    ...heading("risksHeading"),
    ...orElse(
      shown.risks,
      "noRisks",
      (risk) =>
        `- **${inline(risk.label)}** — ${inline(risk.detail)}${aside(t("riskSources", { count: risk.sourceSessionIds.length }))}`,
    ),
    ...heading("decisionsHeading"),
    ...orElse(
      report.decisions,
      "noDecisions",
      (item) => `- **${inline(item.summary)}** — ${inline(item.sessionTitle)}${aside(item.occurredAt)}`,
    ),
  );
  if (report.inProgress.total > 0) {
    const { total, sessions } = report.inProgress;
    lines.push(...heading("inProgressHeading"), t("inProgressRule"), "");
    lines.push(...sessions.map((item) => `- ${inline(item.title)}${when(item, false)}`));
    if (total > sessions.length) lines.push(`- ${t("moreInProgress", { count: total - sessions.length })}`);
    lines.push("");
  }
  const spanning = ["startedEarlier", "continuedLater", "updatedInPeriod"].filter((key) => report.spanning[key].length);
  if (spanning.length) {
    lines.push(...heading("spanningHeading"), t("spanningRule"), "");
    for (const key of spanning) {
      lines.push(`### ${t(key)}`, "");
      lines.push(...report.spanning[key].map((item) => `- ${inline(item.title)}${when(item, true)}`), "");
    }
  }
  lines.push(
    ...heading("trendHeading"),
    ...table(
      [t("date"), t("sessions"), t("events")],
      report.trends.map((point) => [point.date, point.sessions, point.events]),
    ),
    "",
  );
  if (report.timeSlots.length) {
    const hour = (value) => String(value).padStart(2, "0");
    lines.push(
      ...heading("slotsHeading"),
      ...table(
        [t("slot"), t("sessions"), t("events")],
        report.timeSlots.map((s) => [`${hour(s.startHour)}:00–${hour(s.startHour + 3)}:59`, s.sessions, s.events]),
      ),
      "",
    );
  }
  lines.push(...heading("projectsHeading"));
  if (report.projects.length)
    lines.push(
      ...table(
        [t("project"), t("sessions"), t("events"), t("sourceSessions")],
        report.projects.map((p) => [inline(p.projectName), p.sessionCount, p.eventCount, p.sourceSessionIds.length]),
      ),
      "",
    );
  else lines.push(t("noProjects"), "");
  lines.push(...heading("evidenceHeading"), ...(note ? [note, ""] : []));
  lines.push(
    ...orElse(shown.evidence, "noEvidence", (item) => {
      const reference = item.reference ? ` · ${inline(item.reference)}` : "";
      return `- **${inline(item.label)}** — ${inline(item.detail)}${aside(inline(item.sessionTitle) + reference)}`;
    }),
    ...sourceIdLines(report.sourceSessionIds, t, omitSourceIds),
  );
  return `${lines.join("\n")}\n`;
}

/** The search as today: over the stored wording, so it keeps the same evidence whatever language is shown. */
export const searched = (evidence, query) =>
  evidence.filter((item) =>
    [item.label, item.detail, item.reference, item.sessionTitle].some((value) =>
      value?.toLowerCase().includes(query.toLowerCase()),
    ),
  );

/** The export: which facts, then which words. `report` holds every evidence row. */
export function exportReport({ report, risks }, { language, format, query }) {
  const kept = query ? { ...report, evidence: searched(report.evidence, query) } : report;
  return format === "json" ? `${JSON.stringify(kept, null, 2)}\n` : toMarkdown(kept, risks, language);
}
