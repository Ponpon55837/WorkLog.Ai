import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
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
  type ReportWorks,
} from "@work-intelligence/core";
import {
  importedReportBlocksSchema,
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
  public base(
    summaryId: string,
    current?: ReadonlySet<string>,
  ): { summary: ReportSummary; sources: ReportSourceNotice[] } {
    const row = this.db
      .prepare(
        `SELECT s.id,s.request_id,s.project_id,s.source_session_ids_json
         FROM ${throughIndex("sqlite_autoindex_report_summaries_1", "s")}
         WHERE s.id=? AND (s.project_id IS NULL OR ${TRACKED_PROJECT_SQL("s")})`,
      )
      .get(summaryId) as Base | undefined;
    if (!row) throw new ReportPresentationError("not_found");
    let ids: unknown;
    try {
      ids = JSON.parse(row.source_session_ids_json);
    } catch {
      throw new ReportPresentationError("report_unreadable");
    }
    if (!Array.isArray(ids) || ids.length > REPORT_SOURCE_SESSION_LIMIT || !ids.every((id) => typeof id === "string"))
      throw new ReportPresentationError("report_unreadable");
    const rows = readReportSourceRows(this.db, ids);
    // A source of another project is no report of this one.
    if (row.project_id !== null && rows.some((source) => source.here && source.project_id !== row.project_id))
      throw new ReportPresentationError("not_found");
    const summary = this.summaries(summaryId, current);
    if (!summary) throw new ReportPresentationError("not_found");
    // The read shape, without the input's lengths: masking may have lengthened what was saved within them.
    const allowed = new Set(ids);
    const readable = REPORT_SECTION_KEYS.every((key) =>
      importedReportBlocksSchema
        .safeParse(summary[key])
        .data?.every((block) => block.sourceSessionIds.every((id) => allowed.has(id))),
    );
    if (!readable) throw new ReportPresentationError("report_unreadable");
    return {
      // Each field was stored, and is masked, as its own document.
      summary: redactFields(summary, reportBlockShapes()).value,
      sources: reportSourceNotices(this.db, row.request_id, rows),
    };
  }

  public get(summaryId: string): ReportPresentation {
    return runReadTransaction(this.db, () => {
      const { summary, sources } = this.base(summaryId);
      return { ...this.read(summaryId, sources), ...this.works(summary) };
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

  public export(input: {
    summaryId: string;
    revision: number;
    locale: "zh-TW" | "en-US";
    sources?: "count" | "list";
  }): ReportPresentationExport {
    const parsed = reportPresentationExportQuerySchema.safeParse(input);
    if (!parsed.success) throw new ReportPresentationError("invalid_input");
    return runReadTransaction(this.db, () => {
      const { summary: base, sources } = this.base(parsed.data.summaryId);
      const current = this.read(base.id, sources);
      if (current.revision !== parsed.data.revision) throw new ReportPresentationError("conflict");
      const presentation = { ...current, ...this.works(base, true) };
      return {
        outcome: "report_presentation_export",
        summaryId: base.id,
        revision: presentation.revision,
        // A copy without internal ids names its file by the report's days.
        filename: `report-${(presentation.works && parsed.data.sources === "count"
          ? `${base.range.from.slice(0, 10)}-${base.range.to.slice(0, 10)}`
          : base.id
        )
          .replace(/[^a-zA-Z0-9_-]/g, "-")
          .slice(0, 80)}-r${presentation.revision}.md`,
        content: reportPresentationMarkdown(base, presentation, parsed.data.locale, parsed.data.sources),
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
    return writeAdmitted(this.db, admit, UNDER_LOCK, ({ summary: base, sources }) => {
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
      if (JSON.stringify(state) === JSON.stringify(current.state)) return { ...current, ...this.works(base) };
      this.db
        .prepare(
          `INSERT INTO report_presentations (id,summary_id,revision,state_json,actor,created_at) VALUES (?,?,?,?,?,?)`,
        )
        .run(randomUUID(), base.id, current.revision + 1, JSON.stringify(state), "web", nowIso());
      return { ...this.read(input.summaryId, sources), ...this.works(base) };
    });
  }

  /** `works` for a report written by work; nothing for any other, whose answer keeps its shape. */
  private works(summary: ReportSummary, forExport = false): { works?: ReportWorks } {
    if (!isWorkReport(summary)) return {};
    const request = this.db
      .prepare(
        `SELECT id, source_session_ids_json, read_revision, time_zone, period, range_from, range_to, calendar_json
         FROM report_synthesis_requests WHERE id = ?`,
      )
      .get(summary.requestId) as
      | (Parameters<typeof storedCalendar>[0] & { source_session_ids_json: string; read_revision: number | null })
      | undefined;
    let ids: unknown;
    try {
      ids = JSON.parse(request?.source_session_ids_json ?? "");
    } catch {
      throw new ReportPresentationError("not_found");
    }
    if (!Array.isArray(ids) || ids.length > REPORT_SOURCE_SESSION_LIMIT || !ids.every((id) => typeof id === "string"))
      throw new ReportPresentationError("not_found");
    // A request from before stored calendars does not say which instants its days are.
    const calendar = forExport ? storedCalendar(request!) : undefined;
    const works = readReportWorks(this.db, summary, {
      sourceSessionIds: ids,
      readRevision: request!.read_revision,
      ...(calendar ? { running: reportPeriodsFromCalendar(calendar).range } : {}),
    });
    if (!forExport) return { works };
    const notices = reportSourceNotices(this.db, summary.requestId, readReportSourceRows(this.db, ids));
    return { works: { ...works, requested: { ids, notices } } };
  }

  private read(summaryId: string, sources: ReportSourceNotice[]): ReportPresentation {
    const latest = this.db
      .prepare(
        `SELECT revision,state_json,created_at FROM report_presentations WHERE summary_id=? ORDER BY revision DESC LIMIT 1`,
      )
      .get(summaryId) as { revision: number; state_json: string; created_at: string } | undefined;
    const history = readPresentationHistoryPage(this.db, summaryId, {});
    if ("outcome" in history) throw new ReportPresentationError("not_found");
    let state = emptyReportPresentation();
    if (latest) {
      try {
        state = reportPresentationStateSchema.parse(JSON.parse(latest.state_json));
      } catch {
        throw new ReportPresentationError("report_unreadable");
      }
    }
    return {
      outcome: "report_presentation",
      summaryId,
      revision: latest?.revision ?? 0,
      state,
      updatedAt: latest?.created_at,
      history: { items: history.items, completeness: history.completeness },
      sources,
    };
  }
}
