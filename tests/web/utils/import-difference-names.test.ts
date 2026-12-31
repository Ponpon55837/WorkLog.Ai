import { afterEach, describe, expect, it } from "vitest";
import type { ImportDifferenceRow, ImportLinkCopy, ImportLinkEnd } from "@work-intelligence/core";
import { VERSIONED_TABLES } from "../../../packages/core/src/index.js";
import { loadCatalog, locale, t } from "../../../apps/web/src/i18n/index.js";
import { formatDate } from "../../../apps/web/src/utils/format.js";
import { differenceShown, linkCopiesShown } from "../../../apps/web/src/utils/import-difference-names.js";
import { differenceRow } from "../../helpers/import-differences-server.js";

const MORNING = "2026-03-02T09:00:00.000Z";
const EVENING = "2026-03-02T17:30:00.000Z";

const end = (id: string, title: string, time = MORNING, shortId?: string): ImportLinkEnd => ({
  id,
  title,
  time,
  ...(shortId && { shortId }),
});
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
const statements = (row: ImportDifferenceRow) => differenceShown(row).said!;

const named = (title: string, time: string) =>
  t("recordMark.at", { name: t("importDifferences.link.title", { title }), time: formatDate(time) });

afterEach(async () => {
  locale.value = "zh-TW";
});

describe("a link difference in the words of the page", () => {
  it("gives each end its work time, and tells each direction from the other", () => {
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
  });

  it("gives the time even where the titles differ, arrows included", () => {
    const seal = end("cccccccc-3333", "Seal → the pump", EVENING);
    const { file } = statements(rowOf(copy(x, seal, "related"), copy(seal, x)));
    expect(file).toBe(
      t("importDifferences.link.continues", { from: named(seal.title, EVENING), to: named(x.title, MORNING) }),
    );
  });

  it("adds the short ID of an end that has one", () => {
    const [one, other] = [end(x.id, x.title, MORNING, "a"), end(y.id, x.title, MORNING, "b")];
    const { file } = statements(rowOf(copy(one, other, "related"), copy(one, other)));
    const at = (id: string) =>
      t("recordMark.atId", {
        name: t("importDifferences.link.title", { title: x.title }),
        time: formatDate(MORNING),
        id,
      });
    expect(file).toBe(t("importDifferences.link.continues", { from: at("a"), to: at("b") }));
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

  it.each([
    ["another relation", copy(x, y, "related"), copy(y, x), ["relation"], [y.id, y.id]],
    ["another direction", copy(x, y), copy(y, x), ["ends"], [x.id, y.id]],
    ["one side removed", copy(x, y), copy(x, y, "continues", true), ["removed"], [x.id, x.id]],
    ["a related link stored the other way", copy(x, y, "related"), copy(y, x, "related"), [], [x.id, x.id]],
  ])("lists the ends of both cards and says what differs: %s", (_, local, file, differing, first) => {
    const { copies, differs } = linkCopiesShown({ local, file });
    expect(
      Object.entries(differs)
        .filter(([, is]) => is)
        .map(([name]) => name),
    ).toEqual(differing);
    expect([copies.local.from.id, copies.file.from.id]).toEqual(first);
  });

  it.each(VERSIONED_TABLES.filter((table) => table !== "session_links"))(
    "names two records of one name apart: %s",
    (table) => {
      const named = (mark: ImportDifferenceRow["mark"]) =>
        differenceShown(differenceRow(2, { table, newer: null, name: "Fix the valve", mark: mark! })).names;
      const names = [
        named({ time: MORNING }),
        named({ time: EVENING }),
        named({ time: MORNING, shortId: "a" }),
        named({ time: MORNING, shortId: "b" }),
      ].map(([name]) => name!);
      expect(new Set(names).size).toBe(4);
      expect(names[0]).toBe(t("recordMark.at", { name: "Fix the valve", time: formatDate(MORNING) }));
      expect(names[2]).toContain("Fix the valve");
    },
  );
});
