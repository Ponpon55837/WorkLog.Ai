import { reportMarkdownText, type NextStepStatus, type SessionDetail } from "@work-intelligence/core";
import { t } from "../i18n";
import { decisionStanding } from "./decision-follow-up";
import { formatDate } from "./format";
import { closingText } from "./item-closing";
import { markdownCode, markdownInline } from "./knowledge-page-markdown";
import { workSummarySectionLabels } from "./labels";
import { sessionGitSource } from "./session-git";
import { nextStepStatusVisual, sessionVerificationVisual } from "./status";
import { unreadableNote } from "./unreadable";

const MAX_LISTED_FILES = 20;
const SHORT_SHA_LENGTH = 7;

/** A summary keeps its lines and its list markers; the words after them are shown as written. */
function summaryMarkdown(summary: string): string {
  return summary
    .split(/\r?\n/)
    .map((line) => {
      const [, marker = "", text = ""] = /^(\s*(?:(?:[-*]|\d+\.)\s+)?)(.*)$/.exec(line)!;
      return marker + reportMarkdownText(text);
    })
    .join("\n");
}

function withStatus(item: string, status: NextStepStatus | undefined): string {
  if (!status) return item;
  const closing = closingText(status);
  return [item, nextStepStatusVisual[status.status].label, ...(closing ? [markdownInline(closing)] : [])].join(" — ");
}

/** The state of a decision the user made; a rewritten summary may no longer hold the words a decision was saved with. */
function withStanding(item: string, index: number, decisions: SessionDetail["decisions"]): string {
  const decision = decisions.find((saved) => !saved.retiredAt && saved.position === index && saved.text === item);
  const standing = decision && decisionStanding(decision);
  if (!standing) return markdownInline(item);
  const note = standing.note ? [markdownInline(standing.note)] : [];
  return [markdownInline(item), standing.visual.label, ...note].join(" — ");
}

/** What the record cannot show because its stored text is unreadable. */
function unreadableQuotes(parts: readonly string[]): string[] {
  const note = unreadableNote(parts.filter((part) => part !== "workSummary"));
  const quotes = note ? [`> ${note}`] : [];
  if (parts.includes("workSummary")) quotes.push(`> ${t("session.summaryUnreadable")}`);
  return quotes;
}

export function sessionMarkdown(detail: SessionDetail): string {
  const { session, project } = detail;
  const blocks: string[] = [`# ${markdownInline(session.title)}`];

  const verification = sessionVerificationVisual(session).label;
  const verificationSummary = session.verification?.summary?.trim();
  const values = [session.gitBranch, session.commitSha?.slice(0, SHORT_SHA_LENGTH)].filter(Boolean).join(" @ ");
  const git = values || session.checkout ? [values, sessionGitSource(session)].filter(Boolean).join(" — ") : "";
  const agent = [session.agentClient, session.agentModel].filter(Boolean).join(" · ");
  const meta = [
    `- ${t("common.project")}: ${markdownInline(project.name)}`,
    `- ${t("common.completed")}: ${formatDate(session.completedAt)}`,
    `- ${t("common.verification")}: ${verificationSummary ? `${verification} — ${markdownInline(verificationSummary)}` : verification}`,
    ...(git ? [`- ${t("labels.git")}: ${markdownInline(git)}`] : []),
    ...(agent ? [`- ${t("common.agent")}: ${markdownInline(agent)}`] : []),
    ...(session.voided ? [`- ${t("session.voidedLabel")}`] : []),
  ];
  blocks.push(meta.join("\n"));

  blocks.push(...unreadableQuotes(session.unreadable ?? []));

  const summary = session.summary.trim();
  if (summary) blocks.push(summaryMarkdown(summary));

  for (const { key, label } of workSummarySectionLabels) {
    const stored = session.workSummary?.[key] ?? [];
    const items = stored.map((item, index) => {
      if (key === "decisions") return withStanding(item, index, detail.decisions);
      return key === "nextSteps"
        ? withStatus(markdownInline(item), detail.nextStepStatuses?.[index])
        : markdownInline(item);
    });
    if (items.length > 0) blocks.push(`## ${label}\n${items.map((item) => `- ${item}`).join("\n")}`);
  }

  const gaps = session.verification?.gaps ?? [];
  if (gaps.length > 0)
    blocks.push(`## ${t("session.verificationGaps")}\n${gaps.map((gap) => `- ${markdownInline(gap)}`).join("\n")}`);

  const files = session.changedFiles;
  if (files.length > 0) {
    const lines = files.slice(0, MAX_LISTED_FILES).map((file) => `- ${markdownCode(file)}`);
    if (files.length > MAX_LISTED_FILES) {
      lines.push(`- ${t("session.markdownMoreFiles", { count: files.length - MAX_LISTED_FILES })}`);
    }
    // Changed files are file-change metadata, not a Git commit (docs/work-record-and-report-format.md).
    blocks.push(`## ${t("labels.changedFiles")}\n_${t("common.notTheSameAsGit")}_\n\n${lines.join("\n")}`);
  }

  return `${blocks.join("\n\n")}\n`;
}
