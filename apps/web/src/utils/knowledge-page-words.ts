import { KNOWLEDGE_PAGE_DEFAULTS, KNOWLEDGE_PAGE_EARLIER_QUESTIONS } from "@work-intelligence/core";
import { t, type MessageKey } from "../i18n";

type DefaultSlug = (typeof KNOWLEDGE_PAGE_DEFAULTS)[number]["slug"];
/** What the records hold word for word, to the page it is the default of and what the interface calls it. */
type Defaults = Map<string, { slug: DefaultSlug; key: MessageKey }>;

const titleKeys = {
  architecture: "knowledge.defaultPages.architecture",
  "in-progress": "knowledge.defaultPages.inProgress",
  pitfalls: "knowledge.defaultPages.pitfalls",
} as const satisfies Record<DefaultSlug, MessageKey>;
const questionKeys = {
  architecture: "knowledge.defaultPages.architectureQuestion",
  "in-progress": "knowledge.defaultPages.inProgressQuestion",
  pitfalls: "knowledge.defaultPages.pitfallsQuestion",
} as const satisfies Record<DefaultSlug, MessageKey>;
const earlierQuestionKeys = {
  "in-progress": "knowledge.defaultPages.inProgressEarlierQuestion",
} as const satisfies Record<(typeof KNOWLEDGE_PAGE_EARLIER_QUESTIONS)[number]["slug"], MessageKey>;

const defaultTitles: Defaults = new Map();
const defaultQuestions: Defaults = new Map();
for (const { slug, title, question } of KNOWLEDGE_PAGE_DEFAULTS) {
  defaultTitles.set(title, { slug, key: titleKeys[slug] });
  defaultQuestions.set(question, { slug, key: questionKeys[slug] });
}
for (const { slug, question } of KNOWLEDGE_PAGE_EARLIER_QUESTIONS) {
  defaultQuestions.set(question, { slug, key: earlierQuestionKeys[slug] });
}

function inLanguage(defaults: Defaults, stored: string, slug: string | undefined): string {
  const known = defaults.get(stored);
  return known && (slug === undefined || slug === known.slug) ? t(known.key) : stored;
}

/**
 * A page's title in the interface language while it is still the default one, which records hold in Chinese; any other
 * title is somebody's own and is shown as it is. Without a slug the title alone tells. For reading only: what edits or
 * saves a page uses the stored title.
 */
export function knowledgePageTitle(title: string, slug?: string): string {
  return inLanguage(defaultTitles, title, slug);
}

/** The question a page answers, by the same rule as its title. */
export function knowledgePageQuestion(question: string, slug: string): string {
  return inLanguage(defaultQuestions, question, slug);
}
