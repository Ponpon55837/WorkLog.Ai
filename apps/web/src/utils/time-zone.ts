/** The browser's IANA zone: calendar dates the Web sends are days of this zone, so the server counts the same days. */
export function viewerTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}
