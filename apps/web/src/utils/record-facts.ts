import type { KnowledgePageRecord, KnowledgeRecord } from "@work-intelligence/core";
import { formatDate, formatDay, formatDayTime } from "./format";
import { knowledgePageQuestion } from "./knowledge-page-words";
import { knowledgeKindLabels } from "./labels";
import { t } from "../i18n";

/** One line of the facts beside a record. A dated fact names its day and time, the full date on hover. */
export interface RecordFact {
  label: string;
  text: string;
  /** Paths or patterns, one to a line; `text` is what is said when there are none. */
  code?: readonly string[];
  datetime?: string;
  title?: string;
  testid?: string;
}

export function datedFact(label: string, datetime: string): RecordFact {
  return { label, text: formatDayTime(datetime), datetime, title: formatDate(datetime) };
}

/** When a record last changed: the day is what is read, the time is on hover. */
function updatedFact(datetime: string): RecordFact {
  return { ...datedFact(t("knowledge.updatedLabel"), datetime), text: formatDay(datetime) };
}

export function knowledgeFacts(item: KnowledgeRecord): RecordFact[] {
  return [
    { label: t("common.project"), text: item.projectName ?? item.projectId },
    { label: t("knowledge.kindLabel"), text: knowledgeKindLabels[item.kind] },
    updatedFact(item.updatedAt),
  ];
}

/** `question` is that of the version on screen, which may be an older one than `page`. */
export function knowledgePageFacts(page: KnowledgePageRecord, projectName: string): RecordFact[] {
  return [
    { label: t("common.project"), text: projectName },
    ...(page.sourcedThrough ? [updatedFact(page.sourcedThrough)] : []),
    ...(page.version > 0
      ? [{ label: t("knowledge.versionLabel"), text: t("knowledge.version", { version: page.version }) }]
      : []),
  ];
}

/** What the page answers and how far it was checked; these close the column, after the page's contents. */
export function knowledgePageUpkeepFacts(page: KnowledgePageRecord, question: string): RecordFact[] {
  const checked = page.checkedThrough?.completedAt ?? page.sourcedThrough;
  return [
    { label: t("knowledge.questionLabel"), text: knowledgePageQuestion(question, page.slug) },
    checked
      ? {
          ...datedFact("", checked),
          label: t("knowledge.checkedLabel"),
          title: t("knowledge.checkedThroughValue", { value: formatDate(checked) }),
          testid: "knowledge-page-checked",
        }
      : { label: t("knowledge.checkedLabel"), text: t("knowledge.notCheckedYet") },
  ];
}
