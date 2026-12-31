import type { DatabaseSync } from "node:sqlite";
import type { KnowledgePageAuthor } from "@work-intelligence/core";
import type { StoredKnowledgePageSection } from "./knowledge-page-row.js";
import { prepared } from "./prepared-statements.js";
import { parseJson } from "./stored-json.js";

interface Version {
  readonly author: KnowledgePageAuthor;
  readonly sections_json: string;
}

/** The sections of a version; undefined where they cannot be read. */
function textsOf({ sections_json }: Version): Set<string> | undefined {
  const sections = parseJson<Array<Partial<StoredKnowledgePageSection> | null> | undefined>(sections_json, undefined);
  const readable =
    Array.isArray(sections) &&
    sections.every((section) => typeof section?.heading === "string" && typeof section.content === "string");
  return readable
    ? new Set(sections.map((section) => JSON.stringify([section?.heading, section?.content])))
    : undefined;
}

/**
 * Whether the version of the page saved under the key left out a section the user wrote (#747): one the version before
 * it has and it has not, where the first of the versions that have it one after another is the user's. Read from the
 * versions, newest first, until every such section is settled; the same save sent again answers the same. A version
 * that cannot be read may hold the user's words.
 */
export function replacesManualSections(db: DatabaseSync, pageId: string, idempotencyKey: string): boolean {
  const versions = prepared(
    db,
    `SELECT author, sections_json FROM knowledge_page_versions
       WHERE page_id = ? AND version <= (SELECT version FROM knowledge_page_versions
                                         WHERE page_id = ? AND idempotency_key = ?)
       ORDER BY version DESC`,
  ).iterate(pageId, pageId, idempotencyKey) as Iterable<unknown> as Iterable<Version>;
  let kept: Set<string> | undefined;
  let left: string[] | undefined;
  let author: KnowledgePageAuthor = "agent";
  for (const version of versions) {
    const texts = textsOf(version);
    if (!texts) return true;
    if (!kept) {
      kept = texts;
      continue;
    }
    if (left && author === "web" && left.some((text) => !texts.has(text))) return true;
    left = left ? left.filter((text) => texts.has(text)) : [...texts].filter((text) => !kept!.has(text));
    if (left.length === 0) return false;
    ({ author } = version);
  }
  return left !== undefined && author === "web";
}
