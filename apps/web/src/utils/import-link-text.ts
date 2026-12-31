import type { ImportDifferenceRow, ImportLinkCopy, ImportLinkEnd, ImportSide } from "@work-intelligence/core";
import { t } from "../i18n";
import { formatDate } from "./format";

/** A short ID is at least this long, and longer only while the other end's begins the same. */
const SHORT_ID = 8;

function shortId(id: string, other: string): string {
  let length = SHORT_ID;
  while (length < id.length && id.slice(0, length) === other.slice(0, length)) length += 1;
  return id.slice(0, length);
}

/**
 * name(e) = title, where the titles differ; with the work time, where only those match; with a short ID too, where the
 * time reads the same. Judged on what is shown, so two instants of one minute count as one time.
 */
function endName(end: ImportLinkEnd, other: ImportLinkEnd): string {
  const { title } = end;
  if (title !== other.title) return t("importDifferences.link.end", { title });
  const time = formatDate(end.completedAt);
  if (time !== formatDate(other.completedAt)) return t("importDifferences.link.endAt", { title, time });
  return t("importDifferences.link.endAtId", { title, time, id: shortId(end.id, other.id) });
}

/** Who continues whom; a related link has no order, so both copies name its ends in the same one. */
function statement({ from, to, relation, removed }: ImportLinkCopy): string {
  const [first, second] = relation === "related" && to.id < from.id ? [to, from] : [from, to];
  const ends = { from: endName(first, second), to: endName(second, first) };
  const said =
    relation === "continues" ? t("importDifferences.link.continues", ends) : t("importDifferences.link.related", ends);
  return removed ? t("importDifferences.link.removed", { said }) : said;
}

/**
 * The lines that name a row and the fields it is opened to. A link is named by what each copy says, on one line where
 * they say the same; its direction and kind are one statement. Every other row is shown as the API sends it.
 */
export function differenceShown(row: ImportDifferenceRow): {
  names: string[];
  fields: ImportDifferenceRow["fields"];
} {
  if (!row.link) return { names: [row.name], fields: row.fields };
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
