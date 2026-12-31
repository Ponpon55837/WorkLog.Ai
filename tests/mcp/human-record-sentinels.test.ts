/*
 * The sentinels of human-text-sentinels.test.ts, in the texts a person can write outside a Session:
 *
 *   ∀ field f of a Knowledge item, a Knowledge page, a report, a project, ∀ write w of an Agent:
 *     the text of f is in the record or in its history
 *   ∧ (the text of f is in f now ∨ the receipt says that it is not)
 */
import { afterAll, describe, expect, it } from "vitest";
import type { Answered } from "../helpers/entry-computer.js";
import {
  callOf,
  KNOWLEDGE_WRITES,
  operationOf,
  REGISTERED_WRITES,
  REQUEST_WRITES,
  SESSION_WRITES,
} from "../helpers/mcp-write-entries.js";
import { DEPENDS } from "../helpers/write-side-effects.js";
import { WriteWorlds, type WriteEntry, type WriteWorld } from "../helpers/write-world.js";
import { updateKnowledgeInputSchema } from "../../packages/schema/src/index.js";

const KNOWLEDGE_LISTS = ["tags", "references", "appliesTo"] as const;
const KNOWLEDGE_TEXTS = ["title", "body", ...KNOWLEDGE_LISTS] as const;
const REPORT_WRITE = "work_save_report_summary over a version the person wrote in";
const PAGE_WRITE = "work_request_knowledge_page_update of the page that is here";
const ALL_KNOWLEDGE = "work_update_knowledge of every field";

const ENTRIES: Readonly<Record<string, WriteEntry>> = {
  ...SESSION_WRITES,
  ...KNOWLEDGE_WRITES,
  ...REQUEST_WRITES,
  [ALL_KNOWLEDGE]: {
    input: ({ root, ids }) => ({
      projectRoot: root,
      knowledgeId: ids.rule,
      kind: "pattern",
      title: "Agent title",
      body: "Agent body",
      tags: ["agent"],
      references: ["agent.md"],
      appliesTo: ["agent/**"],
    }),
  },
  [PAGE_WRITE]: {
    input: ({ root }) => ({ projectRoot: root, slug: "gates", title: "Agent title", question: "Agent question?" }),
  },
  [REPORT_WRITE]: DEPENDS[REPORT_WRITE]!.entry,
};

/** One text of the person: what holds it now, what keeps it, and how a receipt names it. */
interface Sentinel {
  readonly text: string;
  readonly field: string;
  readonly now: string;
  readonly history: string;
  readonly id: string;
}

const rows = (w: WriteWorld, sql: string, ...values: string[]) =>
  w.user.databaseHandle.prepare(sql).all(...values) as Array<Record<string, string>>;

function writeKnowledge(w: WriteWorld): Sentinel[] {
  return rows(w, "SELECT id FROM knowledge WHERE status = 'active' ORDER BY id").flatMap(({ id = "" }) => {
    const text = (field: string) => `human/${field}/${id}`;
    const saved = w.user.updateKnowledge(
      {
        projectRoot: w.root,
        knowledgeId: id,
        title: text("title"),
        body: text("body"),
        ...Object.fromEntries(KNOWLEDGE_LISTS.map((field) => [field, [text(field)]])),
      },
      "user",
    );
    expect(saved.outcome).toBe("knowledge_updated");
    return KNOWLEDGE_TEXTS.map((field) => ({
      text: text(field),
      field,
      now: "SELECT * FROM knowledge WHERE id = ?",
      history: "SELECT * FROM knowledge_audit WHERE knowledge_id = ?",
      id,
    }));
  });
}

function writePages(w: WriteWorld): Sentinel[] {
  return rows(w, "SELECT id, slug, version FROM knowledge_pages WHERE version > 0 ORDER BY id").flatMap((page) => {
    const [id, slug] = [page.id!, page.slug!];
    const text = (field: string) => `human/${field}/${id}`;
    w.user.requestKnowledgePageUpdate(
      { projectRoot: w.root, slug, title: text("title"), question: text("question") },
      "web",
    );
    const saved = w.user.updateKnowledgePage({
      pageId: id,
      sections: [{ heading: text("heading"), content: text("content"), sourceSessionIds: [w.ids.first!] }],
      baseVersion: Number(page.version),
    });
    expect(saved.outcome).toBe("knowledge_page_updated");
    return ["title", "question", "heading", "content"].map((field) => ({
      text: text(field),
      field: `page ${field}`,
      now: "SELECT * FROM knowledge_pages WHERE id = ?",
      history: "SELECT * FROM knowledge_page_versions WHERE page_id = ?",
      id,
    }));
  });
}

/** The words over a report's own, as the Reports page shows its newest version of the range. */
function writeReports(w: WriteWorld): Sentinel[] {
  const newest =
    "SELECT id FROM report_summaries WHERE id NOT IN (SELECT replaced_id FROM report_summary_replacements)";
  return rows(w, `${newest} ORDER BY id`).map(({ id = "" }) => {
    const text = `human/report/${id}`;
    const saved = w.user.updateReportPresentation({
      summaryId: id,
      expectedRevision: 0,
      state: { pinned: [], hidden: [], overrides: [{ section: "highlights", ordinal: 0, title: text, detail: text }] },
    });
    expect(saved.revision).toBe(1);
    return {
      text,
      field: "report",
      now: `SELECT * FROM report_presentations WHERE summary_id = ? AND summary_id IN (${newest})`,
      history: "SELECT * FROM report_presentations WHERE summary_id = ?",
      id,
    };
  });
}

function writeProject(w: WriteWorld): Sentinel[] {
  const texts = { name: "human project", repositoryUrl: "https://example.test/human" };
  w.user.updateProject(w.projectId, texts);
  const now = "SELECT * FROM projects WHERE id = ?";
  return Object.entries(texts).map(([field, text]) => ({ text, field, now, history: now, id: w.projectId }));
}

const writeAsPerson = (w: WriteWorld) => [
  ...writeKnowledge(w),
  ...writePages(w),
  ...writeReports(w),
  ...writeProject(w),
];

/** What the note of an earlier version is of, by the outcome. */
const EARLIER: Answered = {
  report_summary_saved: ["report"],
  knowledge_page_saved: ["page heading", "page content"],
};

/** What the receipt says it replaced, by the name a sentinel has. */
const toldIn = ({ outcome, replaced, notes }: Answered): string[] => [
  ...(replaced?.items?.map(({ field }: Answered) => field) ?? []),
  ...(notes?.items?.some(({ code }: Answered) => code === "earlier_version_text") ? EARLIER[outcome] : []),
];

function lost(w: WriteWorld, sentinels: readonly Sentinel[], receipt: Answered) {
  const told = toldIn(receipt);
  const holds = (sql: string, { id, text }: Sentinel) => JSON.stringify(rows(w, sql, id)).includes(text);
  const wrong: string[] = [];
  const replaced = new Set<string>();
  for (const sentinel of sentinels) {
    if (holds(sentinel.now, sentinel)) continue;
    replaced.add(sentinel.field);
    if (!holds(sentinel.history, sentinel)) wrong.push(`${sentinel.field}: gone`);
    if (!told.includes(sentinel.field)) wrong.push(`${sentinel.field}: replaced and not told`);
  }
  wrong.push(...told.filter((field) => !replaced.has(field)).map((field) => `${field}: told and not replaced`));
  return { wrong, replaced: [...replaced].sort() };
}

/** The writes that take the place of a text the person wrote before them, and of which. */
const REPLACES: Readonly<Record<string, readonly string[]>> = {
  work_update_knowledge: ["title"],
  [ALL_KNOWLEDGE]: [...KNOWLEDGE_TEXTS].sort(),
  [REPORT_WRITE]: ["report"],
  work_save_knowledge_page: ["page content", "page heading"],
};

const worlds = new WriteWorlds();
afterAll(() => worlds.close());

describe("the text a person wrote outside a Session, under every write of an Agent", () => {
  it("is tried by every write the server registers, and in every text an Agent can send of a Knowledge item", () => {
    expect([...new Set(Object.keys(ENTRIES).map(operationOf))].sort()).toEqual(REGISTERED_WRITES);
    const { projectRoot, knowledgeId, status, confirm, review, kind, ...texts } = updateKnowledgeInputSchema.shape;
    expect([projectRoot, knowledgeId, status, confirm, review, kind].every(Boolean)).toBe(true);
    expect(Object.keys(texts).sort()).toEqual([...KNOWLEDGE_TEXTS].sort());
  });

  it.each(Object.entries(ENTRIES))("%s", async (name, entry) => {
    const w = worlds.open(entry);
    const sentinels = writeAsPerson(w);
    expect(new Set(sentinels.map(({ field }) => field)).size).toBe(12);
    const { body } = await callOf(name)(w, entry);
    expect(lost(w, sentinels, (body ?? {}) as Answered)).toEqual({ wrong: [], replaced: REPLACES[name] ?? [] });
  });
});
