import { localTimeZone } from "@work-intelligence/core";

/** The browser's IANA zone: calendar dates the Web sends are days of this zone, so the server counts the same days. */
export { localTimeZone as viewerTimeZone } from "@work-intelligence/core";

export function datesTimeZone({ from, to }: { from?: string; to?: string }): string | undefined {
  return from || to ? localTimeZone() : undefined;
}
