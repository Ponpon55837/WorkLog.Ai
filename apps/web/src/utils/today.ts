/** The Monday-to-Sunday days of the week `shift` weeks before the week of `today`. */
export function weekDates(today: Date, shift = 0): Date[] {
  const monday = today.getDate() - ((today.getDay() + 6) % 7) - shift * 7;
  return Array.from({ length: 7 }, (_, index) => new Date(today.getFullYear(), today.getMonth(), monday + index));
}
