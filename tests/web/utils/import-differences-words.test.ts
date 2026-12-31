import { afterEach, beforeEach, expect, it } from "vitest";
import { loadCatalog, locale, t } from "../../../apps/web/src/i18n/index.js";
import { differencesResultText, differencesText } from "../../../apps/web/src/utils/labels.js";

beforeEach(async () => {
  await loadCatalog("en-US");
  locale.value = "en-US";
});
afterEach(() => {
  locale.value = "zh-TW";
});

const counts = (undecided: number, waiting = 0) => ({ file: 2, local: 1, undecided, waiting });

it.each([
  [counts(1), "The 1 not chosen also keeps this computer's copy and is listed again next time."],
  [counts(1200), "The 1,200 not chosen also keep this computer's copy and are listed again next time."],
  [counts(1, 1), "The 1 waiting for another choice also keeps this computer's copy and is listed again next time."],
  [counts(2, 2), "The 2 waiting for another choice also keep this computer's copy and are listed again next time."],
  // Two groups together are more than one, whatever each holds.
  [
    counts(2, 1),
    "The 1 not chosen and the 1 waiting for another choice also keep this computer's copy and are listed again next time.",
  ],
])("an import that leaves %j says so in English", (left, said) => {
  expect(differencesText(left).split(". ").slice(1).join(". ")).toBe(said);
});

it.each([
  [1, "The 1 not chosen also kept this computer's copy and is listed again next time."],
  [2, "The 2 not chosen also kept this computer's copy and are listed again next time."],
])("one that left %i says so when it is done", (undecided, said) => {
  expect(differencesResultText(counts(undecided)).split(". ")[1]).toBe(said);
});

it.each(["1 record", "2 records"])("%s deleted without its project stays out", (records) => {
  expect(t("importPutBack.aloneOut", { records })).toBe(
    `Records permanently deleted individually stay out and cannot be put back here: ${records}.`,
  );
});
