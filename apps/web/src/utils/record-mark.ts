import type { ImportRecordMark } from "@work-intelligence/core";
import { t } from "../i18n";
import { formatDate } from "./format";

/** A name with what tells it from another of the same name: its time, and a short ID where one is given. */
export function markedName(name: string, mark: ImportRecordMark | undefined): string {
  if (!mark) return name;
  const { time, shortId } = mark;
  const at = time === null ? undefined : formatDate(time);
  if (shortId === undefined) return at === undefined ? name : t("recordMark.at", { name, time: at });
  return t("recordMark.atId", { name, time: at ?? t("importDifferences.timeUnknown"), id: shortId });
}
