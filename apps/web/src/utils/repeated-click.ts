/** Whether a click is the second of a double click: its first half was meant for what was there before a dialog opened. */
export function isRepeatedClick(event: MouseEvent): boolean {
  return event.detail >= 2;
}
