import { describe, expect, it } from "vitest";
import {
  createProjectInputSchema,
  decideKnowledgeCandidateInputSchema,
  knowledgePageSearchQuerySchema,
  requestKnowledgePageUpdateInputSchema,
  restKnowledgeQuerySchema,
  saveSessionEditsInputSchema,
  sessionsQuerySchema,
  setSessionVoidInputSchema,
  updateKnowledgeInputSchemaBase,
  updateKnowledgePageInputSchema,
  updateProjectGitSourceInputSchema,
  updateProjectInputSchema,
  updateReportPresentationSchema,
  usageScanRequestSchema,
} from "../../../packages/schema/src/index.js";
import { LIST_LIMITS, overLimitText, overListLimitText, TEXT_LIMITS } from "../../../apps/web/src/utils/text-limits.js";

type Takes = (text: string) => boolean;
interface Schema {
  safeParse: (value: unknown) => { success: boolean };
}

const takes =
  (schema: Schema, body: (text: string) => object): Takes =>
  (text) =>
    schema.safeParse(body(text)).success;

const work = { sessionId: "s", idempotencyKey: "k", baseVersion: "v" };
const entry = { projectRoot: "/srv/shop", knowledgeId: "k" };
const candidate = (edits: object) => ({ candidateId: "c", decision: "accept", edits });
const asked = { projectRoot: "/srv/shop", slug: "notes" };
const page = (section: object, more: object = {}) => ({
  pageId: "p",
  sections: [{ heading: "h", content: "c", sourceSessionIds: ["s"], ...section }],
  ...more,
});
const block = (text: object) => ({
  summaryId: "s",
  expectedRevision: 0,
  state: {
    pinned: [],
    hidden: [],
    overrides: [{ section: "themes", ordinal: 0, title: "t", detail: "d", ...text }],
  },
});

/** Every place a limit is used, as the schema that stores what is typed there. */
const TEXTS: Record<keyof typeof TEXT_LIMITS, Takes[]> = {
  projectName: [takes(createProjectInputSchema, (name) => ({ name, rootPath: "/srv" }))],
  folder: [
    takes(createProjectInputSchema, (rootPath) => ({ name: "n", rootPath })),
    takes(updateProjectGitSourceInputSchema, (checkoutRoot) => ({ checkoutRoot })),
  ],
  repositoryUrl: [
    takes(updateProjectInputSchema, (text) => ({
      repositoryUrl: "https://example.invalid/".padEnd(text.length, "a"),
    })),
  ],
  workTitle: [takes(saveSessionEditsInputSchema, (title) => ({ ...work, title }))],
  workSummary: [takes(saveSessionEditsInputSchema, (summary) => ({ ...work, summary }))],
  verificationSummary: [
    takes(saveSessionEditsInputSchema, (summary) => ({ ...work, verification: { status: "passed", summary } })),
  ],
  knowledgeTitle: [
    takes(updateKnowledgeInputSchemaBase, (title) => ({ ...entry, title })),
    takes(decideKnowledgeCandidateInputSchema, (title) => candidate({ title })),
  ],
  knowledgeBody: [
    takes(updateKnowledgeInputSchemaBase, (body) => ({ ...entry, body })),
    takes(decideKnowledgeCandidateInputSchema, (body) => candidate({ body })),
  ],
  pageTitle: [
    takes(updateKnowledgePageInputSchema, (title) => page({}, { title })),
    takes(requestKnowledgePageUpdateInputSchema, (title) => ({ ...asked, title })),
  ],
  pageSlug: [takes(requestKnowledgePageUpdateInputSchema, (slug) => ({ ...asked, slug }))],
  pageQuestion: [takes(requestKnowledgePageUpdateInputSchema, (question) => ({ ...asked, question }))],
  pageHeading: [takes(updateKnowledgePageInputSchema, (heading) => page({ heading }))],
  pageContent: [takes(updateKnowledgePageInputSchema, (content) => page({ content }))],
  voidReason: [takes(setSessionVoidInputSchema, (reason) => ({ sessionId: "s", voided: true, reason }))],
  reportTitle: [takes(updateReportPresentationSchema, (title) => block({ title }))],
  reportDetail: [takes(updateReportPresentationSchema, (detail) => block({ detail }))],
  usageFolder: [takes(usageScanRequestSchema, (folder) => ({ manualFolders: [folder], range: "7d" }))],
  search: [takes(sessionsQuerySchema, (q) => ({ q }))],
  searchMenu: [takes(knowledgePageSearchQuerySchema, (q) => ({ q }))],
};

const LISTS: Record<keyof typeof LIST_LIMITS, Array<(entries: string[]) => boolean>> = {
  workSection: [(outcomes) => saveSessionEditsInputSchema.safeParse({ ...work, workSummary: { outcomes } }).success],
  verificationGaps: [
    (gaps) => saveSessionEditsInputSchema.safeParse({ ...work, verification: { status: "passed", gaps } }).success,
  ],
  tags: [
    (tags) => updateKnowledgeInputSchemaBase.safeParse({ ...entry, tags }).success,
    (tags) => decideKnowledgeCandidateInputSchema.safeParse(candidate({ tags })).success,
  ],
  references: [(references) => updateKnowledgeInputSchemaBase.safeParse({ ...entry, references }).success],
  appliesTo: [
    (appliesTo) => updateKnowledgeInputSchemaBase.safeParse({ ...entry, appliesTo }).success,
    (appliesTo) => decideKnowledgeCandidateInputSchema.safeParse(candidate({ appliesTo })).success,
  ],
  pageSources: [(sourceSessionIds) => updateKnowledgePageInputSchema.safeParse(page({ sourceSessionIds })).success],
};

describe("the limits the web holds back a save at are the server's", () => {
  it.each(Object.entries(TEXTS))("%s", (name, schemas) => {
    const limit = TEXT_LIMITS[name as keyof typeof TEXT_LIMITS];
    for (const accepts of schemas) {
      expect(accepts("a".repeat(limit))).toBe(true);
      expect(accepts("a".repeat(limit + 1))).toBe(false);
    }
  });

  it.each(Object.entries(LISTS))("%s", (name, schemas) => {
    const { items, length } = LIST_LIMITS[name as keyof typeof LIST_LIMITS];
    const entries = (size: number) => Array.from({ length: size }, (_, index) => `n${index}`);
    for (const accepts of schemas) {
      expect(accepts(entries(items))).toBe(true);
      expect(accepts(entries(items + 1))).toBe(false);
      expect(accepts(["a".repeat(length)])).toBe(true);
      expect(accepts(["a".repeat(length + 1)])).toBe(false);
    }
  });
});

it("the search menu takes what every source it asks takes, and no less", () => {
  const sources = [sessionsQuerySchema, restKnowledgeQuerySchema, knowledgePageSearchQuerySchema];
  const taken = (length: number) => sources.every((schema) => schema.safeParse({ q: "a".repeat(length) }).success);
  expect(taken(TEXT_LIMITS.searchMenu)).toBe(true);
  expect(taken(TEXT_LIMITS.searchMenu + 1)).toBe(false);
});

it("counts a text as the server does: trimmed, in the units of its length", () => {
  expect(overLimitText(` ${"a".repeat(80)}\n`, 80)).toBe("");
  expect(overLimitText("🌊".repeat(40), 80)).toBe("");
  expect(overLimitText("🌊".repeat(41), 80)).toContain("82");
  expect(overListLimitText("Tags", undefined, LIST_LIMITS.tags)).toBe("");
});
