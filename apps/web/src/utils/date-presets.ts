import type { DateRange } from "../components/ui/types";
import { localDate, startOfMonth, toDateInputValue } from "./format";

export type DatePresetKey = "all" | "today" | "yesterday" | "7d" | "month";

/** The range a preset stands for on the day `today` (`YYYY-MM-DD`). */
export function datePresetRange(key: DatePresetKey, today: string): DateRange {
  const date = localDate(today);
  const daysBefore = (days: number) =>
    toDateInputValue(new Date(date.getFullYear(), date.getMonth(), date.getDate() - days));
  switch (key) {
    case "all":
      return { from: "", to: "" };
    case "today":
      return { from: today, to: today };
    case "yesterday":
      return { from: daysBefore(1), to: daysBefore(1) };
    case "7d":
      return { from: daysBefore(6), to: today };
    case "month":
      return { from: toDateInputValue(startOfMonth(date)), to: today };
  }
}
