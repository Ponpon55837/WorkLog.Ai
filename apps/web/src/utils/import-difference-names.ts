import type {
  ImportDifferenceRow,
  ImportLinkCopy,
  ImportLinkEnd,
  ImportRecordMark,
  ImportSide,
} from "@work-intelligence/core";
import { t } from "../i18n";
import { formatDate } from "./format";

/** A name with what tells it from another of the same name: always its time, and a short ID where the API gives one. */
export function markedName(name: string, mark: ImportRecordMark | undefined): string {
  if (!mark) return name;
  const { time, shortId } = mark;
  const at = time === null ? undefined : formatDate(time);
  if (shortId === undefined) return at === undefined ? name : t("importDifferences.mark.at", { name, time: at });
  return t("importDifferences.mark.atId", { name, time: at ?? t("importDifferences.timeUnknown"), id: shortId });
}

const endName = (end: ImportLinkEnd): string =>
  markedName(t("importDifferences.link.title", { title: end.title }), end);

/** Who continues whom; a related link has no order, so both copies name its ends in the same one. */
function statement({ from, to, relation, removed }: ImportLinkCopy): string {
  const [first, second] = relation === "related" && to.id < from.id ? [to, from] : [from, to];
  const ends = { from: endName(first), to: endName(second) };
  const said =
    relation === "continues" ? t("importDifferences.link.continues", ends) : t("importDifferences.link.related", ends);
  return removed ? t("importDifferences.link.removed", { said }) : said;
}

/**
 * The lines that name a row and the fields it is opened to. A link is named by what each copy says, on one line where
 * they say the same, and its direction and kind are one statement. Every other row is its record's name and mark.
 */
export function differenceShown(row: ImportDifferenceRow): {
  names: string[];
  fields: ImportDifferenceRow["fields"];
} {
  if (!row.link) return { names: [markedName(row.name, row.mark)], fields: row.fields };
  const said: Record<ImportSide, string> = { local: statement(row.link.local), file: statement(row.link.file) };
  const names =
    said.local === said.file
      ? [said.local]
      : (["local", "file"] as const).map((side) =>
          t("importDifferences.link.ofSide", { side: t(`importDifferences.${side}`), said: said[side] }),
        );
  const others = row.fields.filter(({ field }) => field !== "direction" && field !== "kind");
  return { names, fields: [{ field: "direction", ...said }, ...others] };
}
