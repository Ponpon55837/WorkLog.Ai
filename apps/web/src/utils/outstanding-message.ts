import { t } from "../i18n";

/** Says beside what a batch did how many of its items were gone, which the notice of changed items cannot show. */
export function withGone(message: string, count: number): string {
  return count > 0 ? t("outstanding.someGone", { message, count }) : message;
}
