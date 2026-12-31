import { afterEach, describe, expect, it } from "vitest";
import type { ImportDifferenceRow, ImportLinkCopy, ImportLinkEnd } from "@work-intelligence/core";
import { loadCatalog, locale, t } from "../../../apps/web/src/i18n/index.js";
import { formatDate } from "../../../apps/web/src/utils/format.js";
import { differenceShown } from "../../../apps/web/src/utils/import-link-text.js";
import { differenceRow } from "../../helpers/import-differences-server.js";

const MORNING = "2026-03-02T09:00:00.000Z";
const EVENING = "2026-03-02T17:30:00.000Z";

const end = (id: string, title: string, completedAt = MORNING): ImportLinkEnd => ({ id, title, completedAt });
const copy = (
  from: ImportLinkEnd,
  to: ImportLinkEnd,
  relation: ImportLinkCopy["relation"] = "continues",
  removed = false,
): ImportLinkCopy => ({ from, to, relation, removed });

const rowOf = (local: ImportLinkCopy, file: ImportLinkCopy): ImportDifferenceRow =>
  differenceRow(1, {
    table: "session_links",
    newer: "file",
    fields: [
      { field: "direction", local: local.from.id, file: file.from.id },
      { field: "kind", local: local.relation, file: file.relation },
    ],
    link: { local, file },
  });

const x = end("aaaaaaaa-1111", "Fix the valve", MORNING);
const y = end("bbbbbbbb-2222", "Fix the valve", EVENING);

/** The line of each copy, without the word for its side. */
const statements = (row: ImportDifferenceRow) => {
  const [field] = differenceShown(row).fields;
  return { local: field!.local!, file: field!.file! };
};

const named = (title: string, completedAt: string) =>
  t("importDifferences.link.endAt", { title, time: formatDate(completedAt) });

afterEach(async () => {
  locale.value = "zh-TW";
});

describe("a link difference in the words of the page", () => {
  it("tells two ends of one title apart by their work time, and each direction from the other", () => {
    const related = copy(x, y, "related");
    const forth = differenceShown(rowOf(related, copy(x, y)));
    const back = differenceShown(rowOf(related, copy(y, x)));

    const [first, second] = [named(x.title, MORNING), named(y.title, EVENING)];
    expect(statements(rowOf(related, copy(x, y)))).toEqual({
      local: t("importDifferences.link.related", { from: first, to: second }),
      file: t("importDifferences.link.continues", { from: first, to: second }),
    });
    expect(statements(rowOf(related, copy(y, x))).file).toBe(
      t("importDifferences.link.continues", { from: second, to: first }),
    );
    expect(forth.names).toHaveLength(2);
    expect(forth.names).not.toEqual(back.names);
    expect(forth.fields.map(({ field }) => field)).toEqual(["direction"]);
  });

  it("adds a short ID where the time reads the same too, to the minute", () => {
    const same = end("bbbbbbbb-2222", "Fix the valve", "2026-03-02T09:00:59.000Z");
    const { file } = statements(rowOf(copy(x, same, "related"), copy(x, same)));
    expect(file).toContain("aaaaaaaa");
    expect(file).toContain("bbbbbbbb");
    expect(file).not.toContain("aaaaaaaa-");

    const alike = end("aaaaaaaa-2222", "Fix the valve");
    const longer = statements(rowOf(copy(x, alike, "related"), copy(x, alike))).file;
    expect(longer).toContain("aaaaaaaa-1");
    expect(longer).toContain("aaaaaaaa-2");
  });

  it("marks each of three works of one title by what parts it from the other end", () => {
    const z = end("cccccccc-3333", "Fix the valve", EVENING);
    const withZ = statements(rowOf(copy(x, z), copy(z, x))).local;
    const amongLate = statements(rowOf(copy(y, z), copy(z, y))).local;
    expect(withZ).not.toContain("cccccccc");
    expect(amongLate).toContain("bbbbbbbb");
    expect(amongLate).toContain("cccccccc");
  });

  it("adds nothing to titles that already differ, arrows included", () => {
    const seal = end("cccccccc-3333", "Seal → the pump");
    const { file } = statements(rowOf(copy(x, seal, "related"), copy(seal, x)));
    expect(file).toBe(
      t("importDifferences.link.continues", {
        from: t("importDifferences.link.end", { title: "Seal → the pump" }),
        to: t("importDifferences.link.end", { title: "Fix the valve" }),
      }),
    );
  });

  it("keeps the marks of both ends behind a very long title", () => {
    const title = "Long valve work ".repeat(40);
    const [one, other] = [end(x.id, title, MORNING), end(y.id, title, EVENING)];
    const { file } = statements(rowOf(copy(one, other, "related"), copy(one, other)));
    expect(file).toContain(formatDate(MORNING));
    expect(file).toContain(formatDate(EVENING));
  });

  it("says one line where both copies say the same, and which copy was removed where they do not", () => {
    expect(differenceShown(rowOf(copy(x, y, "related"), copy(y, x, "related"))).names).toHaveLength(1);
    const { local, file } = statements(rowOf(copy(x, y), copy(x, y, "continues", true)));
    expect(file).toBe(t("importDifferences.link.removed", { said: local }));
  });

  it("words the direction in English", async () => {
    await loadCatalog("en-US");
    locale.value = "en-US";
    const { file } = statements(rowOf(copy(x, y, "related"), copy(y, x)));
    expect(file).toContain("continues “Fix the valve”");
  });

  it("leaves a row that is no link as the API sends it", () => {
    const row = differenceRow(2, { newer: null });
    expect(differenceShown(row)).toEqual({ names: [row.name], fields: row.fields });
  });
});
