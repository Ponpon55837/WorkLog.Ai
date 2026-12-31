import type { ImportDifferenceRow, ImportLinkCopy, ImportLinkEnd, ImportSide } from "@work-intelligence/core";
import { t } from "../i18n";
import { markedName } from "./record-mark";

const endName = (end: ImportLinkEnd): string =>
  markedName(t("importDifferences.link.title", { title: end.title }), end);

const swapped = (copy: ImportLinkCopy): ImportLinkCopy => ({ ...copy, from: copy.to, to: copy.from });

/** A related link has no order, so its ends are named in one that does not depend on how it was stored. */
const byId = (copy: ImportLinkCopy): ImportLinkCopy =>
  copy.relation === "related" && copy.to.id < copy.from.id ? swapped(copy) : copy;

/** A related copy lists its ends as the other copy does where that one continues, so only the relation differs. */
function alignedWith(copy: ImportLinkCopy, other: ImportLinkCopy): ImportLinkCopy {
  if (copy.relation === "continues" || other.relation === "related") return byId(copy);
  return copy.from.id === other.from.id ? copy : swapped(copy);
}

/** Both copies of a link in the order to list their ends, and which of what they show differs. */
export function linkCopiesShown({ local, file }: Record<ImportSide, ImportLinkCopy>): {
  copies: Record<ImportSide, ImportLinkCopy>;
  differs: { relation: boolean; ends: boolean; removed: boolean };
} {
  const copies = { local: alignedWith(local, file), file: alignedWith(file, local) };
  const relation = local.relation !== file.relation;
  return {
    copies,
    differs: {
      relation,
      ends: !relation && copies.local.from.id !== copies.file.from.id,
      removed: local.removed !== file.removed,
    },
  };
}

/** Who continues whom. */
function statement(copy: ImportLinkCopy): string {
  const { from, to, relation, removed } = byId(copy);
  const ends = { from: endName(from), to: endName(to) };
  const said =
    relation === "continues" ? t("importDifferences.link.continues", ends) : t("importDifferences.link.related", ends);
  return removed ? t("importDifferences.link.removed", { said }) : said;
}

/**
 * The lines that name a row. A link is named by what each copy says, on one line where they say the same, and `said`
 * is those sentences. Every other row is its record's name and mark.
 */
export function differenceShown(row: ImportDifferenceRow): {
  names: string[];
  said?: Record<ImportSide, string>;
} {
  if (!row.link) return { names: [markedName(row.name, row.mark)] };
  const said: Record<ImportSide, string> = { local: statement(row.link.local), file: statement(row.link.file) };
  const names =
    said.local === said.file
      ? [said.local]
      : (["local", "file"] as const).map((side) =>
          t("importDifferences.link.ofSide", { side: t(`importDifferences.${side}`), said: said[side] }),
        );
  return { names, said };
}
