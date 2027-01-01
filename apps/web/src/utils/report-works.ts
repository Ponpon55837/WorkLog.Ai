import {
  cappedReportRows,
  reportDecisionsAcross,
  reportLaterAbout,
  reportOtherAbout,
  reportWorkGroups,
  type ProjectedReportSection,
  type ReportLaterRecord,
  type ReportOtherSource,
  type ReportSectionKey,
  type ReportWorks,
  type ReportWorksReading,
} from "@work-intelligence/core";
import { t } from "../i18n";
import { reportWorkVisual, rowVerificationVisual, type StatusVisual } from "./status";

/** A run of blocks shown together: a whole section, or the works of one project. */
export interface SynthesisPart {
  key: string;
  section: ProjectedReportSection;
  blocks: ProjectedReportSection["blocks"];
  /** Whether the section's menu stands at this part; a section has one. */
  menu: boolean;
  heading?: string;
  /** Said in place of the blocks where the section has none of its own to show. */
  note?: string;
}

export interface ReportWorkRecordRow {
  sessionId: string;
  title: string;
  about: string;
  visual: StatusVisual;
}

/** How many sources no work cites show before the rest is folded. */
const OTHER_ROWS = 10;

/** The order of a report by work; a section the reader pinned goes before it. */
const WORK_REPORT_ORDER: readonly ReportSectionKey[] = ["highlights", "decisions", "risks"];

/** On screen every work keeps its paragraph, so its text can be read and edited, however many there are. */
function workParts(section: ProjectedReportSection, reading: ReportWorksReading): SynthesisPart[] {
  if (section.key === "highlights")
    return reportWorkGroups(reading, reading.works).map(({ project, entries }, index) => ({
      key: `${section.key}:${index}`,
      section,
      blocks: entries.map(({ block }) => block) as SynthesisPart["blocks"],
      menu: index === 0,
      heading: project,
    }));
  if (section.key === "risks")
    return [{ key: section.key, section, blocks: section.blocks, menu: true, heading: reading.t.uncertain }];
  const across = [...reportDecisionsAcross(reading, reading.works)];
  return [
    {
      key: section.key,
      section,
      blocks: across,
      menu: true,
      ...(across.length ? { heading: reading.t.decisionsAcross } : { note: t("reports.workDecisionsStated") }),
    },
  ];
}

export function synthesisParts(
  sections: readonly ProjectedReportSection[],
  reading: ReportWorksReading | null,
): SynthesisPart[] {
  if (!reading) return sections.map((section) => ({ key: section.key, section, blocks: section.blocks, menu: true }));
  const rank = ({ key, pinned }: ProjectedReportSection) => (pinned ? -1 : WORK_REPORT_ORDER.indexOf(key));
  return [...sections].sort((a, b) => rank(a) - rank(b)).flatMap((section) => workParts(section, reading));
}

export function laterRow(reading: ReportWorksReading, record: ReportLaterRecord): ReportWorkRecordRow {
  return {
    sessionId: record.sessionId,
    title: reading.line(record.title),
    about: reportLaterAbout(reading, record),
    visual: rowVerificationVisual({ verificationStatus: record.verification, unreadable: record.unreadable }),
  };
}

function otherRow(reading: ReportWorksReading, source: ReportOtherSource): ReportWorkRecordRow {
  return {
    sessionId: source.sessionId,
    title: reading.line(source.title),
    about: reportOtherAbout(reading, source),
    visual: reportWorkVisual({ state: source.state, verification: source.next?.verification ?? source.verification }),
  };
}

/** The listed sources no work cites: the first of them, and the rest to fold. */
export function otherRows(reading: ReportWorksReading): Record<"first" | "rest", ReportWorkRecordRow[]> {
  const rows = reading.facts.others.map((source) => otherRow(reading, source));
  const first = cappedReportRows(rows, OTHER_ROWS);
  return { first: [...first], rest: rows.slice(first.length) };
}

/** Every source no work cites, also those the report only counts. */
export function otherCount({ others, othersOmitted, voided, unreadable }: ReportWorks): number {
  return others.length + othersOmitted.reduce((sum, { count }) => sum + count, 0) + voided + unreadable;
}

/** The records that came or changed after the report and that no work lists, because each lists only so many. */
export function unlistedLaterCount({ works, laterCount }: ReportWorks): number {
  return laterCount - new Set(works.flatMap(({ later }) => later.map(({ sessionId }) => sessionId))).size;
}
