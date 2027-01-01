import type { ApiErrorCode, UndeterminedReports, WorkReport } from "@work-intelligence/core";
import { intlLocale, t, translatedRecord, type MessageKey, locale } from "../i18n";

/** How many kept reports a deletion names. */
const NAMED_REPORTS = 5;

/** A deletion's completion message, saying so when the database file was not rewritten after it. */
export function withRewriteNote(message: string, fileRewritten: boolean): string {
  return fileRewritten ? message : `${message} ${t("common.databaseFileNotRewritten")}`;
}

/** One per language and shape: building one costs far more than using it, and a list formats a time or two on each row. */
const formatters = new Map<string, Intl.DateTimeFormat>();

/** The local date and time in the language of the interface. */
function formatLocal(date: Date, options: Intl.DateTimeFormatOptions): string {
  const key = intlLocale() + JSON.stringify(options);
  let formatter = formatters.get(key);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(intlLocale(), { ...options, timeZone: "UTC" });
    formatters.set(key, formatter);
  }
  // Read as if it were UTC, so a kept formatter holds no time zone that the computer may have left since.
  return formatter.format(date.getTime() - date.getTimezoneOffset() * 60_000);
}

export function formatTimeOfDay(value: string): string {
  return formatLocal(new Date(value), { hour: "numeric", minute: "2-digit" });
}

/**
 * A date with its year, month or day in words. In Chinese the day comes from `common.monthDay` and its siblings, which
 * set the numbers off from the words (「12 月 25 日」) as `Intl` does not; every such date goes through here.
 */
export function formatCalendar(value: Date, options: Intl.DateTimeFormatOptions): string {
  if (intlLocale() !== "zh-TW") return formatLocal(value, options);
  const parts = { year: value.getFullYear(), month: value.getMonth() + 1, day: value.getDate() };
  if (!options.dateStyle && !options.day) return t(options.year ? "common.yearMonth" : "common.monthName", parts);
  const withYear = Boolean(options.dateStyle || options.year);
  return [
    t(withYear ? "common.yearMonthDay" : "common.monthDay", parts),
    options.weekday ? weekdayLabel(value) : "",
    options.timeStyle ? formatTimeOfDay(value.toISOString()) : "",
  ]
    .filter(Boolean)
    .join(" ");
}

export function formatDate(value: string): string {
  return formatCalendar(new Date(value), { dateStyle: "medium", timeStyle: "short" });
}

/** The date in digits alone, for the end of a narrow row. */
export function formatShortDate(value: string): string {
  return formatLocal(new Date(value), { month: "numeric", day: "numeric" });
}

export function formatWeekdayTime(value: string): string {
  return formatLocal(new Date(value), {
    month: "numeric",
    day: "numeric",
    weekday: "short",
    hour: "numeric",
    minute: "2-digit",
  });
}

export function formatClock(value: string): string {
  return formatLocal(new Date(value), { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
}

/**
 * When something on Today happened, as a day rather than "6 hours ago". In a list today's entry shows its time alone,
 * the day being today; elsewhere (`named`) the time comes with the word.
 */
export function formatPointerTime(value: string, named = false, now = new Date()): string {
  const date = new Date(value);
  const days = dayIndex(now) - dayIndex(date);
  if (days === 0) return named ? `${t("common.today")} ${formatClock(value)}` : formatClock(value);
  if (days === 1) return t("common.yesterday");
  return formatLocal(
    date,
    date.getFullYear() === now.getFullYear()
      ? { month: "numeric", day: "numeric" }
      : { year: "numeric", month: "numeric", day: "numeric" },
  );
}

/** The day alone, to start a sentence with: today, yesterday, or the date. */
export function formatPointerDay(value: string, now = new Date()): string {
  return dayIndex(now) === dayIndex(new Date(value)) ? t("common.today") : formatPointerTime(value, false, now);
}

export function formatReadableSummary(value: string): string {
  const normalized = value.replace(/\r\n?/g, "\n").trim();
  if (!normalized) {
    return "";
  }

  return normalized.replace(/\s+Status signals\s*:/i, "\n\nStatus signals:\n").replace(/\n{3,}/g, "\n\n");
}

/** The first sentence of a record's own words, without its closing full stop: a list has room for one. */
export function firstSentence(value: string): string {
  const [line = ""] = formatReadableSummary(value).split("\n");
  return line.split(/(?<=[。！？])|(?<=[.!?])\s/)[0]!.replace(/。$/, "");
}

export function toDateInputValue(value: Date): string {
  const year = value.getFullYear();
  const month = String(value.getMonth() + 1).padStart(2, "0");
  const day = String(value.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/** Local midnight of a `YYYY-MM-DD` day. */
export function localDate(value: string): Date {
  return new Date(`${value}T00:00:00`);
}

/** The Monday that starts the week of `value`: every week of the app runs Monday to Sunday. */
export function mondayOf(value: Date): Date {
  return new Date(value.getFullYear(), value.getMonth(), value.getDate() - ((value.getDay() + 6) % 7));
}

/** Spoken form of a calendar day ("November 5, 2026" / "2026年11月5日"); local time, like the day grid that builds the Dates. */
export function formatFullDate(value: Date): string {
  return formatCalendar(value, { dateStyle: "long" });
}

/** "2026/11/05" for one day, "2026/11/01 – 2026/11/05" for a range; an open end reads as an ellipsis. */
export function formatDateRangeText(range: { from: string; to: string }): string {
  const format = (value: string) => value.replaceAll("-", "/");
  return range.from === range.to ? format(range.from) : `${format(range.from || "…")} – ${format(range.to || "…")}`;
}

/** "Today" or "Yesterday", for the two days that are named by a word. */
function namedDay(date: Date, now: Date): string | undefined {
  const daysAgo = dayIndex(now) - dayIndex(date);
  if (daysAgo === 0) return t("common.today");
  if (daysAgo === 1) return t("common.yesterday");
  return undefined;
}

/** "Today", "Yesterday", then the date. */
export function formatDay(value: string, now = new Date()): string {
  const date = new Date(value);
  return namedDay(date, now) ?? formatPeriodDay(date, now);
}

/** "Today 03:00", "Yesterday 03:00", then the date: how the management pages name a recent moment. */
export function formatDayTime(value: string, now = new Date()): string {
  return `${formatDay(value, now)} ${formatClock(value)}`;
}

/** The reports a project deletion keeps because nobody can tell whether they cite it; empty when there is none. */
export function undeterminedReportsNote({ items, count }: UndeterminedReports): string {
  if (count === 0) return "";
  const titles = items
    .slice(0, NAMED_REPORTS)
    .map(({ title, rangeFrom, rangeTo }) => `${title} (${formatDateRangeText({ from: rangeFrom, to: rangeTo })})`);
  if (titles.length < count) titles.push(t("session.deleteSessionKnowledgeMore"));
  return t("projects.undeterminedReports", {
    count: formatCount(count),
    titles: titles.join(t("common.listSeparator")),
  });
}

/** "12 月 23 日"; the year is written only when it is not this one. */
function formatPeriodDay(date: Date, now: Date): string {
  const parts = { year: date.getFullYear(), month: date.getMonth() + 1, day: date.getDate() };
  return t(parts.year === now.getFullYear() ? "common.monthDay" : "common.yearMonthDay", parts);
}

/** "12 月 21 日至 12 月 27 日"; the year is written only when it is not this one. */
export function formatPeriodRange(range: { from: string; to: string }, now = new Date()): string {
  const day = (value: string) => formatPeriodDay(localDate(value), now);
  return range.from === range.to
    ? day(range.from)
    : t("reports.rangeText", { from: day(range.from), to: day(range.to) });
}

export function startOfMonth(value: Date): Date {
  return new Date(value.getFullYear(), value.getMonth(), 1);
}

function formatReportDay(value: string): string {
  const [, month = "", day = ""] = value.split("-");
  return `${month}/${day}`;
}

export function formatReportTrendLabel(value: string, granularity: WorkReport["trendGranularity"]): string {
  if (granularity === "month") {
    const [year = "", month = ""] = value.split("-");
    return `${year}/${month}`;
  }
  return formatReportDay(value);
}

/** Keeps the end of a label (e.g. the deepest folders of a path) within `maxDisplayUnits`. */
export function graphNodeLabelTail(value: string, maxDisplayUnits = 25): string {
  const reversed = [...value].reverse().join("");
  const truncated = graphNodeLabel(reversed, maxDisplayUnits);
  return truncated === reversed ? value : `…${[...truncated.slice(0, -1)].reverse().join("")}`;
}

/** Truncates a graph label to `maxDisplayUnits` (CJK characters count as 2 units). */
export function graphNodeLabel(value: string, maxDisplayUnits = 25): string {
  let displayUnits = 0;
  let label = "";
  for (const character of value) {
    // The null-to-extended-ASCII range is intentional: it estimates display width for graph labels.
    // eslint-disable-next-line no-control-regex
    const characterUnits = /[^\u0000-\u00ff]/u.test(character) ? 2 : 1;
    if (displayUnits + characterUnits > maxDisplayUnits) {
      return `${label}…`;
    }
    label += character;
    displayUnits += characterUnits;
  }
  return label;
}

const apiErrorMessages: Record<string, string> = translatedRecord({
  invalid_input: "format.theInputIsInvalidCheck",
  not_found: "format.theRequestedDataWasNot",
  conflict: "format.theDataChangedRefreshAnd",
  payload_too_large: "format.theDataExceedsTheSize",
  unsupported_media_type: "format.theRequestFormatIsNot",
  host_not_allowed: "format.theRequestHostIsNot",
  origin_not_allowed: "format.theRequestOriginIsNot",
  service_unavailable: "format.theServiceIsTemporarilyUnavailable",
  project_not_found: "format.projectNotFoundRefreshThe",
  invalid_bundle: "format.theImportFileIsInvalid",
  unsupported_schema: "format.theImportFileSData",
  invalid_project_deletion_confirmation: "format.theDeletionConfirmationIsInvalid",
  project_location_confirmation_required: "format.beforeRelocatingATrackedProject",
  project_location_conflict: "format.theNewFolderOverlapsAnother",
  project_location_invalid: "format.chooseAFolderThatExists",
  git_source_not_checkout: "format.gitSourceNotCheckout",
  git_source_not_containing: "format.gitSourceNotContaining",
  git_source_not_witnessed: "format.gitSourceNotWitnessed",
  follow_requires_own_checkout: "format.followRequiresOwnCheckout",
  backup_unavailable: "format.backupsAreUnavailableRightNow",
  backup_worker_out_of_memory: "format.theOperationRanOutOfMemory",
  database_busy: "format.theDatabaseIsBusyPlease",
  database_read_only: "format.theDatabaseIsReadOnly",
  database_disk_full: "format.theDiskIsFull",
  server_restart_required: "format.serverRestartRequired",
  project_name_mismatch: "format.theNameDoesNotMatch",
  project_backup_failed: "format.couldNotCreateAndVerify",
  project_delete_failed: "format.theDeletionDidNotFinish",
  session_not_found: "format.sessionNotFoundRefresh",
  session_not_voided: "format.onlyVoidedSessionsCanBeDeleted",
  session_cited_by_pending_cleanup: "format.sessionCitedByPendingCleanup",
  session_backup_failed: "format.couldNotBackUpBeforeSessionDeletion",
  session_delete_failed: "format.sessionDeletionDidNotFinish",
  report_unreadable: "format.reportUnreadable",
  knowledge_page_not_found: "format.knowledgePageNotFoundRefresh",
  knowledge_page_default: "format.defaultKnowledgePagesCannotBeDeleted",
  knowledge_page_changed: "knowledge.knowledgePageChangedBeforeDeletion",
  convention_limit_reached: "knowledge.conventionLimitReached",
  import_plan_changed: "projects.importPlanChanged",
  export_incomplete: "projects.couldNotExportProjectData",
  network_error: "common.cannotReachTheLocalApi",
  malformed_response: "common.theApiResponseWasMalformed",
} satisfies Partial<Record<ApiErrorCode | "network_error" | "malformed_response", MessageKey>>);

export function errorMessage(error: unknown, fallback: string): string {
  if (typeof error === "object" && error !== null && "code" in error && "status" in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string") {
      // The API words this one itself: the field, its size, the limit and what to do.
      if (code === "stored_value_too_large" && error instanceof Error) return error.message;
      return apiErrorMessages[code] ?? fallback;
    }
  }
  return error instanceof Error ? error.message : fallback;
}

/** "12 分鐘前" / "昨天 18:40" / "9 月 20 日" — pair with a title tooltip carrying formatDate(). */
export function formatRelative(value: string, now = new Date()): string {
  const date = new Date(value);
  const diffMinutes = Math.round((now.getTime() - date.getTime()) / 60_000);
  if (diffMinutes < 1) {
    return t("format.justNow");
  }
  if (diffMinutes < 60) {
    return t("format.minutesAgo", { diffMinutes });
  }
  const time = formatLocal(date, { hour: "2-digit", minute: "2-digit", hour12: false });
  const dayDiff = dayIndex(now) - dayIndex(date);
  if (dayDiff === 0) {
    return t("format.hoursAgo", { value: Math.round(diffMinutes / 60) });
  }
  if (dayDiff === 1) {
    return t("format.yesterday", { time });
  }
  const sameYear = date.getFullYear() === now.getFullYear();
  return formatCalendar(date, sameYear ? { month: "short", day: "numeric" } : { dateStyle: "medium" });
}

/** How many calendar days ago a moment fell; 0 for today. */
export function calendarDaysSince(value: string, now = new Date()): number {
  return Math.max(0, dayIndex(now) - dayIndex(new Date(value)));
}

/** The number of the local calendar day: its date counted in UTC, where every day is as long as the next. */
function dayIndex(date: Date): number {
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86_400_000;
}

export function formatDayGroup(value: string, now: Date): string {
  const date = new Date(value);
  const named = namedDay(date, now);
  if (named) return named;
  const sameYear = date.getFullYear() === now.getFullYear();
  return formatCalendar(date, sameYear ? { month: "long", day: "numeric", weekday: "short" } : { dateStyle: "long" });
}

/** The Connections page's day: 今天 / 昨天 / 12 月 23 日 週三, with the year only when it is another one. */
export function formatShortDay(value: string, now = new Date()): string {
  const date = new Date(value);
  const named = namedDay(date, now);
  if (named) return named;
  const parts = { year: date.getFullYear(), month: date.getMonth() + 1, day: date.getDate() };
  return date.getFullYear() === now.getFullYear()
    ? t("format.monthDayWeekday", { ...parts, weekday: weekdayLabel(date) })
    : t("format.fullDay", parts);
}

export function formatMonthDay(value: string, now = new Date()): string {
  const date = new Date(value);
  const parts = { year: date.getFullYear(), month: date.getMonth() + 1, day: date.getDate() };
  return date.getFullYear() === now.getFullYear() ? t("common.monthDay", parts) : t("format.fullDay", parts);
}

export function formatShortDayTime(value: string, now = new Date()): string {
  return `${formatShortDay(value, now)} ${formatClock(value)}`;
}

/** Elapsed time between two ISO instants, e.g. 「1 天 3 小時」「45 分鐘」; empty when the order is reversed. */
export function formatDuration(from: string, to: string): string {
  const minutes = Math.round((Date.parse(to) - Date.parse(from)) / 60_000);
  if (!Number.isFinite(minutes) || minutes < 0) {
    return "";
  }
  if (minutes < 1) {
    return t("format.under1Minute");
  }
  const days = Math.floor(minutes / 1_440);
  const hours = Math.floor((minutes % 1_440) / 60);
  const rest = minutes % 60;
  const parts = [
    days ? t("format.durationDays", { days }) : "",
    hours ? t("format.durationHours", { hours }) : "",
    !days && rest ? t("format.durationMinutes", { rest }) : "",
  ];
  return parts.filter(Boolean).join(" ");
}

/** A whole-millisecond duration with locale digit grouping, e.g. 「1,234 ms」. */
export function formatMilliseconds(value: number): string {
  return t("format.milliseconds", { value: new Intl.NumberFormat(intlLocale()).format(value) });
}

/** A whole character count with locale digit grouping, e.g. 「12,345 chars」. */
export function formatCharacters(value: number): string {
  return t("format.characters", { value: new Intl.NumberFormat(intlLocale()).format(value) });
}

/** A 0–1 ratio as a whole percentage in the interface locale, e.g. 「42%」. */
export function formatPercent(value: number): string {
  return new Intl.NumberFormat(intlLocale(), { style: "percent", maximumFractionDigits: 0 }).format(value);
}

/** A Session counts as updated when it changed more than a minute after it was finalized. */
export function wasUpdatedAfterFinalize(session: { createdAt: string; updatedAt: string }): boolean {
  return Date.parse(session.updatedAt) - Date.parse(session.createdAt) > 60_000;
}

/** File sizes in the largest unit that keeps the number at least 1 (B, KB, MB, GB). */
export function formatBytes(bytes: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  // By the figure that will be shown: 1023.96 KB rounds to 1024.0, which is 1.0 MB.
  while (Number(value.toFixed(1)) >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${unit === 0 ? value : value.toFixed(1)} ${units[unit]}`;
}

/** Weekday name for the current locale (週日 / Sun); `narrow` gives 日 in Chinese and stays short in English. */
export function weekdayLabel(date: Date, utc = false, width: "short" | "narrow" = "short"): string {
  const weekday = width === "narrow" && intlLocale() !== "zh-TW" ? "short" : width;
  return new Intl.DateTimeFormat(intlLocale(), { weekday, ...(utc ? { timeZone: "UTC" } : {}) }).format(date);
}

/** A whole count with locale digit grouping, e.g. 「12,345」. */
export function formatCount(value: number): string {
  return new Intl.NumberFormat(intlLocale()).format(Math.round(value));
}

interface TokenUnit {
  size: number;
  digits: number;
}

// English steps by thousands (K, M, B), Chinese by ten thousands. The unit's name comes from `Intl`, so it is not
// written here.
const TOKEN_UNITS: Record<"en-US" | "zh-TW", { gap: string; units: readonly TokenUnit[] }> = {
  "en-US": {
    gap: "",
    units: [
      { size: 1e3, digits: 1 },
      { size: 1e6, digits: 1 },
      { size: 1e9, digits: 2 },
    ],
  },
  "zh-TW": {
    gap: " ",
    units: [
      { size: 1e4, digits: 1 },
      { size: 1e8, digits: 2 },
    ],
  },
};

function compactSuffix(size: number): string {
  const parts = new Intl.NumberFormat(intlLocale(), { notation: "compact" }).formatToParts(size);
  return parts.find((part) => part.type === "compact")?.value ?? "";
}

/**
 * A token count in one compact style per language: 999, 1.2K, 34.5M, 1.02B, or 9,999, 210 萬, 1.02 億 (trailing zeros
 * dropped). A value that rounds up to the next unit moves to it, so 999,960 reads 1M, never 1000K. The exact value
 * belongs in a `title` or a table through `formatCount`.
 */
export function formatTokens(value: number): string {
  const { gap, units } = TOKEN_UNITS[locale.value];
  const abs = Math.abs(value);
  // The list is short and ascending: the last unit the value reaches is the count of units it reaches, less one.
  let index = units.filter((unit) => abs >= unit.size).length - 1;
  if (index < 0) return formatCount(value);
  const scale = (position: number): number => Number((abs / units[position]!.size).toFixed(units[position]!.digits));
  const next = units[index + 1];
  if (next && scale(index) >= next.size / units[index]!.size) index += 1;
  const unit = units[index]!;
  const number = new Intl.NumberFormat(intlLocale(), { maximumFractionDigits: unit.digits }).format(scale(index));
  return `${value < 0 ? "-" : ""}${number}${gap}${compactSuffix(unit.size)}`;
}

/** A ratio as a multiple with one decimal under 100 (12.4) and none above, without the × sign. */
export function formatMultiple(value: number): string {
  return new Intl.NumberFormat(intlLocale(), { maximumFractionDigits: value >= 100 ? 0 : 1 }).format(value);
}

/** A millisecond span as 「2 小時 5 分」 / "2 hr 5 min", through the same wording as `formatDuration`. */
export function formatDurationMs(value: number): string {
  return formatDuration(new Date(0).toISOString(), new Date(Math.max(0, value)).toISOString());
}
