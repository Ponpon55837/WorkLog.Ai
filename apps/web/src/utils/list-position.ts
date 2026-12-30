import type { ListFoot } from "../composables/useGrowingList";
import { t } from "../i18n";
import { formatCount } from "./format";

/**
 * Where a record stands in its list, from 1. Empty when the list does not hold it, or when the total is not known or was
 * counted after records on screen left the list: the next read brings both, and until then no number is made up.
 */
export function listPosition(place: number, total: number | undefined): string {
  if (total === undefined || place < 1 || place > total) return "";
  return t("attention.position", { index: formatCount(place), total: formatCount(total) });
}

/** How many records a list holds, beside its title; `searched`: only those a search found. */
export function listTotalText({ total }: Pick<ListFoot, "total">, searched?: string): string {
  if (total === undefined) return t("ui.listUncounted");
  return t(searched ? "ui.listMatched" : "ui.listTotal", { count: formatCount(total) });
}
