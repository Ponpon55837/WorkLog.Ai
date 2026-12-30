import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { KNOWLEDGE_PAGE_DEFAULTS, KNOWLEDGE_PAGE_EARLIER_QUESTIONS } from "../../../packages/core/src/index.js";
import { loadCatalog, locale } from "../../../apps/web/src/i18n/index.js";
import { attentionTitle } from "../../../apps/web/src/utils/attention.js";
import { knowledgePageQuestion, knowledgePageTitle } from "../../../apps/web/src/utils/knowledge-page-words.js";

const CJK = /[\u3000-\u9fff]/;
/** Every title and question a default page can hold, those of an earlier version's file among them. */
const QUESTIONS = [...KNOWLEDGE_PAGE_DEFAULTS, ...KNOWLEDGE_PAGE_EARLIER_QUESTIONS];

beforeAll(() => loadCatalog("en-US"));
afterAll(() => {
  locale.value = "zh-TW";
});

describe("the words of a default Knowledge page", () => {
  it("are the stored ones in 繁體中文", () => {
    locale.value = "zh-TW";
    for (const { slug, title } of KNOWLEDGE_PAGE_DEFAULTS) expect(knowledgePageTitle(title, slug)).toBe(title);
    for (const { slug, question } of QUESTIONS) expect(knowledgePageQuestion(question, slug)).toBe(question);
  });

  it("are English in English, each its own", () => {
    locale.value = "en-US";
    const shown = [
      ...KNOWLEDGE_PAGE_DEFAULTS.map(({ slug, title }) => knowledgePageTitle(title, slug)),
      ...QUESTIONS.map(({ slug, question }) => knowledgePageQuestion(question, slug)),
    ];
    expect(shown.filter((words) => CJK.test(words))).toEqual([]);
    expect(new Set(shown).size).toBe(shown.length);
    expect(knowledgePageTitle("常見陷阱")).toBe("Common gotchas");
    expect(attentionTitle({ kind: "knowledge_page", title: "常見陷阱" })).toBe("Common gotchas");
  });

  it("stay what somebody made them, whatever the language", () => {
    locale.value = "en-US";
    expect(knowledgePageTitle("果園的陷阱", "pitfalls")).toBe("果園的陷阱");
    expect(knowledgePageQuestion("果園在哪裡？", "pitfalls")).toBe("果園在哪裡？");
    expect(knowledgePageTitle("常見陷阱", "orchard-traps")).toBe("常見陷阱");
    expect(attentionTitle({ kind: "knowledge", title: "常見陷阱" })).toBe("常見陷阱");
  });
});
