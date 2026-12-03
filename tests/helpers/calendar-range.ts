import { isCalendarRangeIssue, type CalendarRangeIssue } from "../../packages/core/src/index.js";

/** The result of a read whose range the test expects to be accepted; a refusal fails the test with its reason. */
export function inRange<T extends object>(value: T | CalendarRangeIssue): T {
  if (isCalendarRangeIssue(value)) throw new Error(`Range refused: ${value.issue} ${value.field}: ${value.reason}`);
  return value;
}
