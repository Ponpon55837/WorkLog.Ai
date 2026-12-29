import type { ReportViewPeriod } from "../stores/reports";
import { localDate, toDateInputValue } from "./format";

/** The date of the period `step` periods away. Month, quarter and year land on day 1, so a short month is not skipped. */
export function shiftReportDate(period: ReportViewPeriod, date: string, step: -1 | 1): string {
  const day = localDate(date);
  if (period === "day" || period === "week") day.setDate(day.getDate() + step * (period === "week" ? 7 : 1));
  else if (period === "month" || period === "quarter") {
    day.setMonth(day.getMonth() + step * (period === "quarter" ? 3 : 1), 1);
  } else if (period === "year") day.setFullYear(day.getFullYear() + step, day.getMonth(), 1);
  return toDateInputValue(day);
}
