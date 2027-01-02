import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  decode,
  emptyReportPresentation,
  isWorkReport,
  REPORT_SECTION_KEYS,
  REPORT_SOURCE_SESSION_LIMIT,
  type ReportPresentation,
  type ReportPresentationState,
  type ReportPresentationExport,
  type ReportPresentationHistoryResult,
  type ReportSourceNotice,
  type ReportSummary,
  type Unreadable,
} from "@work-intelligence/core";
import {
  reportPresentationStateSchema,
  reportPresentationExportQuerySchema,
  reportPresentationHistoryQuerySchema,
  updateReportPresentationSchema,
} from "@work-intelligence/schema";
import { nowIso } from "@work-intelligence/shared";
import { redactFields } from "./secret-redaction.js";
import { reportBlockShapes, redactStored } from "./stored-json-shapes.js";
import { reportPresentationMarkdown } from "./report-presentation-export.js";
import { readPresentationHistoryPage } from "./report-presentation-history.js";
import { runReadTransaction } from "./sqlite-transaction.js";
import { UNDER_LOCK, writeAdmitted } from "./observation-stamp.js";
import { throughIndex } from "./database-schema.js";
import { TRACKED_PROJECT_SQL } from "./query/single-candidate.js";
import { readReportSourceRows, reportSourceNotices } from "./report-source-states.js";
import { readReportWorks } from "./report-works-service.js";
import { reportPeriodsFromCalendar, storedCalendar } from "./report-service.js";
import { CELLS } from "./stored-cells.js";
import { joinMarks } from "./stored-fields.js";
import { withoutWord } from "./stored-json.js";

type PresentedSources = { sources: ReportSourceNotice[] } & Unreadable<"sources">;
type Base = { id: string; project_id: string | null; source_session_ids_json: string; request_id: string };
export class ReportPresentationError extends Error {
  public constructor(public readonly code: "not_found" | "report_unreadable" | "conflict" | "invalid_input") {
    super("Report presentation is unavailable.");
  }
}

export class ReportPresentationService {
  public constructor(
    private readonly db: DatabaseSync,
    private readonly summaries: (summaryId: string, current?: ReadonlySet<string>) => ReportSummary | undefined,
  ) {}

  /**
   * The report as stored and masked, and its sources as they are now: a missing report and an unreadable one are refused apart.
   * `current` is that of `ReportSynthesisService.getReportSummaryById`.
   */
  public base(summaryId: string, current?: ReadonlySet<string>): { summary: ReportSummary } & PresentedSources {
    const row = this.db
      .prepare(
        `SELECT s.id,s.request_id,s.project_id,s.source_session_ids_json
         FROM ${throughIndex("sqlite_autoindex_report_summaries_1", "s")}
         WHERE s.id=? AND (s.project_id IS NULL OR ${TRACKED_PROJECT_SQL("s")})`,
      )
      .get(summaryId) as Base | undefined;
    if (!row) throw new ReportPresentationError("not_found");
    const ids = withoutWord(
      decode(CELLS.report_summaries.source_session_ids_json, row.source_session_ids_json),
      "beside",
    );
    if (ids && ids.length > REPORT_SOURCE_SESSION_LIMIT) throw new ReportPresentationError("report_unreadable");
    const rows = readReportSourceRows(this.db, ids ?? []);
    // A source of another project is no report of this one.
    if (row.project_id !== null && rows.some((source) => source.here && source.project_id !== row.project_id))
      throw new ReportPresentationError("not_found");
    const summary = this.summaries(summaryId, current);
    if (!summary) throw new ReportPresentationError("not_found");
    // Each column is read by itself: what nobody can read of them is named in `summary.unreadable`.
    const allowed = ids && new Set(ids);
    const cited = REPORT_SECTION_KEYS.flatMap((key) => summary[key].flatMap((block) => block.sourceSessionIds));
    if (allowed && cited.some((id) => !allowed.has(id))) throw new ReportPresentationError("report_unreadable");
    return {
      // Each field was stored, and is masked, as its own document.
      summary: redactFields(summary, reportBlockShapes()).value,
      sources: reportSourceNotices(this.db, row.request_id, rows),
      ...(ids ? {} : { unreadable: ["sources"] }),
    };
  }

  public get(summaryId: string): ReportPresentation {
    return runReadTransaction(this.db, () => {
      const { summary, ...sources } = this.base(summaryId);
      return this.withWorks(this.read(summaryId, sources), summary);
    });
  }

  public history(input: { summaryId: string; cursor?: string; limit?: number }): ReportPresentationHistoryResult {
    const parsed = reportPresentationHistoryQuerySchema.safeParse(input);
    if (!parsed.success) throw new ReportPresentationError("invalid_input");
    return runReadTransaction(this.db, () => {
      this.base(parsed.data.summaryId);
      const page = readPresentationHistoryPage(this.db, parsed.data.summaryId, parsed.data);
      return "outcome" in page
        ? page
        : { outcome: "report_presentation_history", summaryId: parsed.data.summaryId, ...page };
    });
  }

  public export(input: { summaryId: string; revision: number; locale: "zh-TW" | "en-US" }): ReportPresentationExport {
    const parsed = reportPresentationExportQuerySchema.safeParse(input);
    if (!parsed.success) throw new ReportPresentationError("invalid_input");
    return runReadTransaction(this.db, () => {
      const { summary: base, ...sources } = this.base(parsed.data.summaryId);
      const current = this.read(base.id, sources);
      if (current.revision !== parsed.data.revision) throw new ReportPresentationError("conflict");
      const presentation = this.withWorks(current, base, true);
      return {
        outcome: "report_presentation_export",
        summaryId: base.id,
        revision: presentation.revision,
        // A report written by work shows no id of its version, so its file is named by its days.
        filename: `report-${(presentation.works
          ? `${base.range.from.slice(0, 10)}-${base.range.to.slice(0, 10)}`
          : base.id
        )
          .replace(/[^a-zA-Z0-9_-]/g, "-")
          .slice(0, 80)}-r${presentation.revision}.md`,
        content: reportPresentationMarkdown(base, presentation, parsed.data.locale),
      };
    });
  }

  public update(input: {
    summaryId: string;
    expectedRevision: number;
    state: ReportPresentationState;
  }): ReportPresentation {
    const parsed = updateReportPresentationSchema.safeParse(input);
    if (!parsed.success) throw new ReportPresentationError("invalid_input");
    const sanitized = reportPresentationStateSchema.safeParse(
      redactStored("report_presentations", "state_json", parsed.data.state).value,
    );
    if (!sanitized.success) throw new ReportPresentationError("invalid_input");
    const state = sanitized.data;
    const admit = () => ({ found: this.base(input.summaryId) });
    return writeAdmitted(this.db, admit, UNDER_LOCK, ({ summary: base, ...sources }) => {
      const current = this.read(input.summaryId, sources);
      if (current.revision !== input.expectedRevision) throw new ReportPresentationError("conflict");
      if (
        state.overrides.some((item) => !base[item.section][item.ordinal]) ||
        [...state.hidden, ...state.pinned].some((key) => !base[key].length)
      )
        throw new ReportPresentationError("invalid_input");
      state.hidden = REPORT_SECTION_KEYS.filter((key) => state.hidden.includes(key));
      state.overrides.sort(
        (a, b) =>
          REPORT_SECTION_KEYS.indexOf(a.section) - REPORT_SECTION_KEYS.indexOf(b.section) || a.ordinal - b.ordinal,
      );
      if (JSON.stringify(state) === JSON.stringify(current.state)) return this.withWorks(current, base);
      this.db
        .prepare(
          `INSERT INTO report_presentations (id,summary_id,revision,state_json,actor,created_at) VALUES (?,?,?,?,?,?)`,
        )
        .run(randomUUID(), base.id, current.revision + 1, JSON.stringify(state), "web", nowIso());
      return this.withWorks(this.read(input.summaryId, sources), base);
    });
  }

  private withWorks(presentation: ReportPresentation, summary: ReportSummary, forExport = false): ReportPresentation {
    const works = this.works(summary, forExport);
    return { ...presentation, ...works, ...joinMarks<"state" | "works" | "sources">(presentation, works) };
  }

  /** `works` for a report written by work; nothing for any other, whose answer keeps its shape. */
  private works(summary: ReportSummary, forExport = false): Pick<ReportPresentation, "works"> & Unreadable<"works"> {
    if (!isWorkReport(summary)) return {};
    const request = this.db
      .prepare(
        `SELECT id, source_session_ids_json, read_revision, time_zone, period, range_from, range_to, calendar_json
         FROM report_synthesis_requests WHERE id = ?`,
      )
      .get(summary.requestId) as
      | (Parameters<typeof storedCalendar>[0] & { source_session_ids_json: string; read_revision: number | null })
      | undefined;
    if (!request) throw new ReportPresentationError("not_found");
    const ids = withoutWord(
      decode(CELLS.report_synthesis_requests.source_session_ids_json, request.source_session_ids_json),
      "beside",
    );
    if (!ids) return { unreadable: ["works"] };
    if (ids.length > REPORT_SOURCE_SESSION_LIMIT) throw new ReportPresentationError("not_found");
    // A request from before stored calendars does not say which instants its days are.
    const calendar = forExport ? storedCalendar(request) : ({ kind: "absent" } as const);
    const works = readReportWorks(this.db, summary, {
      sourceSessionIds: ids,
      readRevision: request.read_revision,
      ...(calendar.kind === "value" ? { running: reportPeriodsFromCalendar(calendar.value).range } : {}),
    });
    if (!forExport) return { works };
    const requestedNotices = reportSourceNotices(this.db, summary.requestId, readReportSourceRows(this.db, ids));
    const unread = calendar.kind === "unreadable" ? { running: "unreadable" as const } : {};
    return { works: { ...works, ...unread, requestedNotices } };
  }

  private read(summaryId: string, { sources, ...marks }: PresentedSources): ReportPresentation {
    const latest = this.db
      .prepare(
        `SELECT revision,state_json,created_at FROM report_presentations WHERE summary_id=? ORDER BY revision DESC LIMIT 1`,
      )
      .get(summaryId) as { revision: number; state_json: string; created_at: string } | undefined;
    const history = readPresentationHistoryPage(this.db, summaryId, {});
    if ("outcome" in history) throw new ReportPresentationError("not_found");
    const stored = decode(CELLS.report_presentations.state_json, latest?.state_json);
    const state = stored.kind === "value" ? (stored.value as ReportPresentationState) : emptyReportPresentation();
    return {
      outcome: "report_presentation",
      summaryId,
      revision: latest?.revision ?? 0,
      state,
      updatedAt: latest?.created_at,
      history,
      sources,
      ...joinMarks<"state" | "sources">(marks, stored.kind === "unreadable" ? { unreadable: ["state"] } : {}),
    };
  }
}
