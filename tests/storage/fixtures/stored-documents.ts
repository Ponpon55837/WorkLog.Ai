// Valid stored JSON documents for every column with names: names hold valid values, and each text position takes the
// next string `text` gives, so a caller decides where secrets and their pieces fall. Fictional data only.
import type { ProjectDataTable } from "../../../packages/core/src/index.js";
import {
  reportPresentationStateSchema,
  storedKnowledgePageSectionsSchema,
  storedKnowledgeReviewSchema,
  storedKnowledgeSnapshotSchema,
  storedReportBlocksSchema,
  verificationSchema,
} from "../../../packages/schema/src/index.js";
import type { Random } from "./redaction-differential.js";

type Text = () => string;

const pick = <T>(random: Random, items: readonly T[]): T => items[Math.floor(random() * items.length)]!;
const SECTIONS = ["themes", "highlights", "verification", "comparison", "risks", "decisions", "nextSteps"] as const;
const time = (random: Random) =>
  `2026-0${1 + Math.floor(random() * 9)}-1${Math.floor(random() * 9)}T0${Math.floor(random() * 9)}:15:00.${100 + Math.floor(random() * 899)}Z`;
const sessionId = (random: Random) => `session-${Math.floor(random() * 1e9).toString(36)}`;
const ids = (random: Random) => Array.from({ length: 1 + Math.floor(random() * 3) }, () => sessionId(random));

/** The schema, the stored column, and a maker of valid documents. */
export interface StoredDocument {
  table: ProjectDataTable;
  column: string;
  schema: { safeParse(value: unknown): { success: boolean; error?: { issues: Array<{ code: string }> } } };
  make(random: Random, text: Text): unknown;
}

export const STORED_DOCUMENTS: Readonly<Record<string, StoredDocument>> = {
  verification: {
    table: "sessions",
    column: "verification_json",
    schema: verificationSchema,
    make: (random, text) => {
      const status = pick(random, ["passed", "failed"] as const);
      // The summary may come before or after the status: a caller's key order is kept.
      return random() < 0.5
        ? { summary: text(), status, gaps: [text(), text()] }
        : { status, summary: text(), gaps: [text(), text()] };
    },
  },
  reportBlocks: {
    table: "report_summaries",
    column: "themes_json",
    schema: storedReportBlocksSchema,
    make: (random, text) =>
      Array.from({ length: 3 }, () => ({ title: text(), detail: text(), sourceSessionIds: ids(random) })),
  },
  knowledgePageSections: {
    table: "knowledge_pages",
    column: "sections_json",
    schema: storedKnowledgePageSectionsSchema,
    make: (random, text) =>
      Array.from({ length: 3 }, (_, index) => ({
        heading: `Heading ${index} ${pick(random, ["setup", "keys", "deploy", "notes"])}`,
        content: text(),
        sourceSessionIds: ids(random),
        ...(random() < 0.5 ? { sourcedThrough: random() < 0.8 ? time(random) : null } : {}),
      })),
  },
  reportPresentation: {
    table: "report_presentations",
    column: "state_json",
    schema: reportPresentationStateSchema,
    make: (random, text) => ({
      pinned: [pick(random, SECTIONS)],
      hidden: [],
      overrides: Array.from({ length: 3 }, (_, ordinal) => ({
        section: pick(random, SECTIONS),
        ordinal,
        title: text(),
        detail: text(),
      })),
    }),
  },
  knowledgeReview: {
    table: "knowledge",
    column: "review_json",
    schema: storedKnowledgeReviewSchema,
    make: (random) => ({ reason: "contradicted", sessionId: sessionId(random), at: time(random) }),
  },
  knowledgeSnapshot: {
    table: "knowledge_audit",
    column: "before_json",
    schema: storedKnowledgeSnapshotSchema,
    make: (random, text) => ({
      id: `knowledge-${Math.floor(random() * 1e9)}`,
      projectId: "project-1",
      projectName: text(),
      sessionId: sessionId(random),
      idempotencyKey: `key-${Math.floor(random() * 1e9)}`,
      kind: pick(random, ["decision", "pattern", "gotcha", "procedure", "skill"]),
      title: text(),
      body: text(),
      tags: [text()],
      references: [text()],
      status: pick(random, ["active", "archived"]),
      createdAt: time(random),
      updatedAt: time(random),
      appliesTo: [text()],
      lastConfirmedAt: time(random),
      review: { reason: "contradicted", sessionId: sessionId(random), at: time(random) },
      conventionWithdrawal: { at: time(random), by: pick(random, ["user", "agent", "system"]), reason: "archived" },
    }),
  },
};

/** Text positions take `pieces` in order from a random start; the others take filler. */
export function textSlots(random: Random, pieces: readonly string[], filler: () => string): Text {
  const start = Math.floor(random() * 3);
  let slot = 0;
  return () => {
    const at = slot - start;
    slot += 1;
    const text = at >= 0 && at < pieces.length ? pieces[at]! : filler();
    // Every text position of these schemas is non-blank.
    return text.trim() === "" ? `note${text}` : text;
  };
}
