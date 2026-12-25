/**
 * What a hidden or snoozed reminder is compared by (#725). `own` is the reminder's own content; `related` names each
 * record it is about, by the part it plays. Neither holds a time or a count of the project.
 */
export interface ReminderFacts {
  own: unknown;
  related: readonly string[];
}
