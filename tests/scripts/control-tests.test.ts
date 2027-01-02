// What scripts/control-tests.mjs takes for a control, for its name, and for a browser test that names it.
import { describe, expect, it } from "vitest";
import { against, controlsOf, testedBy, writtenIn } from "../../scripts/control-tests.mjs";

const zh = {
  "shop.find": "找檔名",
  "shop.open": "打開「{name}」",
  "shop.more": "載入更多",
  "shop.count": "{count} 筆|{count} 筆們",
  ...Object.fromEntries(Array.from({ length: 21 }, (_, index) => [`filler.${index}`, `填充句 ${index}`])),
};
const en = {
  "shop.find": "Find a file",
  "shop.open": "Open “{name}”",
  "shop.more": "Load more",
  "shop.count": "{count:item|items}",
  ...Object.fromEntries(Array.from({ length: 21 }, (_, index) => [`filler.${index}`, `Filler ${index}`])),
};
const controls = (template: string, script = "", path = "components/domain/Shop.vue") =>
  controlsOf(
    path,
    `<script setup lang="ts">\n${script}\n</script>\n<template><div>${template}</div></template>`,
    (text) => text in zh,
  );
/** The controls of `template` that the test code `code` does not name. */
const untested = (template: string, code: string) =>
  controls(template)
    .filter((control) => !testedBy([writtenIn(code)], [zh, en])(control))
    .map(({ id }) => id.replace("components/domain/Shop.vue ", ""));

const FIND = `<UiTextInput v-model="text" :label="t('shop.find')" />`;
const OPEN = `<UiButton :aria-label="t('shop.open', { name })" @click="open">{{ t("shop.more") }}</UiButton>`;

describe("a control without a browser test", () => {
  it.each([
    ["no test at all", ""],
    ["only a comment", `// page.getByLabel(tt("shop.find")) 找檔名\n/* "shop.find" */ run();`],
    ["only a type or an import", `import "shop.find"; let key: "shop.find";`],
    ["a part of its name", `page.getByLabel("找檔");`],
    ["a pattern that fits more than 20 sentences", `page.getByLabel(/./);`],
  ])("is reported with %s", (_case, code) => {
    expect(untested(FIND, code)).toEqual(["<UiTextInput> shop.find"]);
  });

  it.each([
    ["its key", `page.getByLabel(tt("shop.find")).fill("a");`],
    ["its words in 繁體中文", `page.getByLabel("找檔名").fill("a");`],
    ["its words in English", "page.getByLabel(`Find a file`).fill('a');"],
    ["a pattern that fits few sentences", `page.getByLabel(/^找檔/).fill("a");`],
  ])("is accepted once a test names it by %s", (_case, code) => {
    expect(untested(FIND, code)).toEqual([]);
  });

  it("is found by words with a value in them", () => {
    expect(untested(OPEN, `page.getByRole("button", { name: "打開「燈塔」" }).click();`)).toEqual([]);
    expect(untested(OPEN, "page.getByRole('button', { name: `打開「${title}」` }).click();")).toEqual([]);
    expect(untested(OPEN, "page.getByRole('button', { name: `${title}」` }).click();")).toHaveLength(1);
  });

  it("is found by its data-testid, whole or with a value in it", () => {
    const template = '<UiButton :data-testid="`fold-${name}`" @click="open" /><button data-testid="pick" @click="a" />';
    expect(untested(template, `page.getByTestId("fold-files"); page.locator('[data-testid="pick"] svg');`)).toEqual([]);
    expect(untested(template, "page.getByTestId(`fold-${name}`);")).toEqual(["<button> #pick"]);
    expect(untested(template, `page.getByTestId("folder"); page.getByTestId("picker");`)).toHaveLength(2);
  });
});

describe("the name of a control", () => {
  const ids = (...given: Parameters<typeof controls>) => controls(...given).map(({ id }) => id.split("> ")[1]);

  it("is its label before its other words, and a choice of two counts as both", () => {
    expect(ids(`<UiButton :title="t('shop.find')" :label="x ? t('shop.more') : t('shop.open')" @click="a" />`)).toEqual(
      ["shop.more shop.open"],
    );
  });

  it("is followed into the script, and comes from the field around a box without one", () => {
    expect(ids(`<UiButton @click="a">{{ words }}</UiButton>`, `const words = computed(() => t("shop.more"));`)).toEqual(
      ["shop.more"],
    );
    expect(ids(`<UiField :label="t('shop.find')"><UiTextInput v-model="a" /></UiField>`)).toEqual(["shop.find"]);
  });

  it("is never what its handler says afterwards, nor the name of a control inside it", () => {
    expect(ids(`<button @click="say(t('shop.more'))">{{ name }}</button>`)).toEqual(["(no name)"]);
    expect(
      ids(
        `<UiBoxRow :title="t('shop.find')" @select="a"><UiButton @click="b">{{ t("shop.more") }}</UiButton></UiBoxRow>`,
      ),
    ).toEqual(["shop.find", "shop.more"]);
  });

  it("is asked of a control, not of a wrapper that passes events on or of a part that is named where it is used", () => {
    expect(ids(`<ReaderBar @back="back" /><p>{{ t("shop.find") }}</p>`)).toEqual([]);
    expect(ids(`<button @click="a"><slot /></button>`, "", "components/ui/UiButton.vue")).toEqual([]);
    expect(ids(`<button @click="a" /><button @click="b" />`)).toEqual(["(no name)", "(no name) (2)"]);
  });
});

it("a list of older controls only shrinks", () => {
  const [control] = controls(FIND);
  expect(against(new Set([control!.id]), [control!])).toEqual({ fresh: [], gone: [] });
  expect(against(new Set(), [control!])).toEqual({ fresh: [control], gone: [] });
  expect(against(new Set([control!.id]), [])).toEqual({ fresh: [], gone: [control!.id] });
});
