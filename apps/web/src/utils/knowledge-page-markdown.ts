import {
  filenamePart,
  reportMarkdownText,
  type KnowledgePageAuthor,
  type KnowledgePageSection,
} from "@work-intelligence/core";
import { t } from "../i18n";
import { formatDate } from "./format";
import { parseLine, type TextLine } from "./knowledge-page-text";

function inline(value: string): string {
  return reportMarkdownText(value.replace(/\s*[\r\n]+\s*/g, " ").trim());
}

/**
 * Lines the page shows apart stay apart in Markdown: only two items of one list touch. A number that does not follow
 * the item above it is escaped, because a Markdown list would renumber it.
 */
function bodyMarkdown(content: string): string {
  const out: string[] = [];
  let previous: TextLine | undefined;
  for (const line of content.split(/\r?\n/).map(parseLine)) {
    if (!line.text) {
      if (out.at(-1)) out.push("");
      previous = undefined;
      continue;
    }
    const text = reportMarkdownText(line.text);
    const follows = previous?.number !== undefined && line.number === previous.number + 1;
    const sameList = (line.bullet && previous?.bullet) || follows;
    if (out.at(-1) && !sameList) out.push("");
    if (line.bullet) out.push(`- ${text}`);
    else if (line.number === undefined) out.push(text.replace(/^(\d+)\.(?=\s|$)/, "$1\\."));
    else out.push(`${line.number}${previous?.number !== undefined && !follows ? "\\" : ""}. ${text}`);
    previous = line;
  }
  return out.join("\n").trimEnd();
}

function sourceLine(sessionId: string, title: string | undefined): string {
  const id = sessionId.includes("`") ? inline(sessionId) : `\`${sessionId.replace(/[\r\n]+/g, " ")}\``;
  return `- ${id} — ${title === undefined ? t("knowledge.exportSourceUnreadable") : inline(title)}`;
}

/** One Knowledge page version as a Markdown file. Everything in it comes from the values passed in. */
export function knowledgePageMarkdown(input: {
  projectName: string;
  slug: string;
  title: string;
  question: string;
  version: number;
  isCurrent: boolean;
  author: KnowledgePageAuthor;
  savedAt: string;
  exportedAt: string;
  sections: readonly KnowledgePageSection[];
  sourceTitles: ReadonlyMap<string, string>;
}): { content: string; filename: string } {
  const meta = [
    t("knowledge.exportProject", { project: inline(input.projectName) }),
    input.isCurrent
      ? t("knowledge.exportVersion", { version: input.version })
      : t("knowledge.exportOlderVersion", { version: input.version }),
    t("knowledge.exportAuthor", { author: input.author === "agent" ? "Agent" : t("knowledge.editedByHand") }),
    t("knowledge.exportSavedAt", { time: formatDate(input.savedAt) }),
    t("knowledge.exportExportedAt", { time: formatDate(input.exportedAt) }),
    t("knowledge.exportQuestion", { question: inline(input.question) }),
  ];
  const blocks = [`# ${inline(input.title)}`, meta.map((line) => `- ${line}`).join("\n")];
  for (const section of input.sections) {
    blocks.push(`## ${inline(section.heading)}`);
    const body = bodyMarkdown(section.content);
    if (body) blocks.push(body);
    if (section.sourceSessionIds.length > 0) {
      const sources = section.sourceSessionIds.map((id) => sourceLine(id, input.sourceTitles.get(id)));
      blocks.push(t("knowledge.exportSources"), sources.join("\n"));
    }
  }
  return {
    content: `${blocks.join("\n\n")}\n`,
    filename: `knowledge-page-${filenamePart(input.slug, "page")}-v${input.version}.md`,
  };
}
