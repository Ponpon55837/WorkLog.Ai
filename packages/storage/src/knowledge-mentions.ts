/*
 * Decides whether a changed path is one this Knowledge is about: it names the path, or its appliesTo lists it. Every
 * pass over text or paths is charged to the caller's match budget before it runs.
 */
import type { DatabaseSync } from "node:sqlite";
import { decode } from "@work-intelligence/core";
import { chargeAppliesTo, chargeNormalizePath, type AppliesToBudget } from "./applies-to-match.js";
import { normalizePath, type PathContext } from "./search-text.js";
import { byIdList, idListJson } from "./query/single-candidate.js";
import { CELLS } from "./stored-cells.js";

export interface KnowledgeText {
  title: string;
  body: string;
  references: readonly string[];
}

export interface KnowledgeTextRow extends Omit<KnowledgeText, "references"> {
  id: string;
  /** Undefined where nobody can read which paths it names there. */
  references: readonly string[] | undefined;
}

export interface MentionSet {
  /** Normalized path-like words of the references, title and body, then the non-glob appliesTo entries. */
  mentions: Set<string>;
  /** Every part after a slash of a mentioned URL or absolute path, so `/src/a.ts` at the end of a URL names `src/a.ts`. */
  tails: Set<string>;
}

/** @internal test-only */
export const MAX_MENTIONS = 50;

const MAX_MENTION_LENGTH = 1_000;
const SCAN_UNITS_PER_CHAR = 2;
const DELIMITERS = new Set([..."`\"'()[]<>,;"].map((character) => character.charCodeAt(0)));
const SLASH = 47;

function slashCount(text: string): number {
  let count = 0;
  for (let at = text.indexOf("/"); at >= 0; at = text.indexOf("/", at + 1)) count += 1;
  return count;
}

function isPathLike(word: string): boolean {
  if (word.includes("/")) return true;
  const dot = word.lastIndexOf(".");
  if (dot < 0 || dot === word.length - 1) return false;
  for (let at = dot + 1; at < word.length; at += 1) {
    const code = word.charCodeAt(at);
    const alphanumeric = (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
    if (!alphanumeric) return false;
  }
  return true;
}

function trimTrailing(word: string): string {
  let end = word.length;
  while (end > 0 && ".,:;".includes(word[end - 1]!)) end -= 1;
  return end === word.length ? word : word.slice(0, end);
}

function pathLikeWords(text: string, into: string[]): void {
  let start = -1;
  for (let at = 0; at <= text.length && into.length < MAX_MENTIONS; at += 1) {
    const code = at < text.length ? text.charCodeAt(at) : 32;
    if (code > 32 && !DELIMITERS.has(code)) {
      if (start < 0) start = at;
      continue;
    }
    if (start >= 0 && at - start <= MAX_MENTION_LENGTH) {
      const word = trimTrailing(text.slice(start, at));
      if (isPathLike(word)) into.push(word);
    }
    start = -1;
  }
}

function addTails(path: string, tails: Set<string>): void {
  for (let at = path.indexOf("/"); at >= 0 && at < path.length - 1; at = path.indexOf("/", at + 1)) {
    tails.add(path.slice(at + 1));
  }
}

/** `undefined` when the budget ran out. `patterns` are the normalized non-glob appliesTo entries. */
export function mentionSetOf(
  text: KnowledgeText,
  patterns: readonly string[],
  contexts: PathContext[],
  budget: AppliesToBudget,
): MentionSet | undefined {
  const parts = [...text.references, text.title, text.body];
  const characters = parts.reduce((total, part) => total + part.length, 0);
  if (!chargeAppliesTo(budget, SCAN_UNITS_PER_CHAR * characters + 1)) return undefined;
  const words: string[] = [];
  for (const part of parts) pathLikeWords(part, words);
  const mentions = new Set(patterns);
  const tails = new Set<string>();
  for (const word of words) {
    if (!chargeNormalizePath(budget, word, contexts)) return undefined;
    const path = normalizePath(word, contexts);
    if (!path) continue;
    mentions.add(path);
    if (path.charCodeAt(0) !== SLASH && !word.includes("://")) continue;
    if (!chargeAppliesTo(budget, path.length * (slashCount(path) + 1) + 1)) return undefined;
    addTails(path, tails);
  }
  return { mentions, tails };
}

function isDirect(set: MentionSet, path: string, uniqueNames: ReadonlySet<string> | undefined): boolean {
  if (set.mentions.has(path) || set.tails.has(path)) return true;
  const lastSlash = path.lastIndexOf("/");
  for (let slash = path.indexOf("/"); slash >= 0 && slash < lastSlash; slash = path.indexOf("/", slash + 1)) {
    if (set.mentions.has(path.slice(slash + 1))) return true;
  }
  if (!uniqueNames) return false;
  const name = path.slice(lastSlash + 1);
  return uniqueNames.has(name) && set.mentions.has(name);
}

function mentionedNamesAppearingOnce(set: MentionSet, paths: readonly string[]): Set<string> {
  const counts = new Map<string, number>();
  for (const path of paths) {
    const name = path.slice(path.lastIndexOf("/") + 1);
    if (set.mentions.has(name)) counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return new Set([...counts].filter(([, count]) => count === 1).map(([name]) => name));
}

/**
 * Flags each distinct normalized path as direct or not; `undefined` when the budget ran out. With `byName`, a mentioned
 * bare file name also counts when it is the only one of that name among `paths`.
 */
export function directFlags(
  set: MentionSet,
  paths: readonly string[],
  byName: boolean,
  budget: AppliesToBudget,
): boolean[] | undefined {
  if (!chargeAppliesTo(budget, paths.length + 1)) return undefined;
  const uniqueNames = byName ? mentionedNamesAppearingOnce(set, paths) : undefined;
  const flags: boolean[] = [];
  for (const path of paths) {
    if (!chargeAppliesTo(budget, path.length * (slashCount(path) + 1) + 1)) return undefined;
    flags.push(isDirect(set, path, uniqueNames));
  }
  return flags;
}

export function* knowledgeTextRows(db: DatabaseSync, ids: readonly string[]): Generator<KnowledgeTextRow> {
  const rows = db
    .prepare(
      `SELECT k.id, k.title, k.body, k.references_json
       FROM ${byIdList("sqlite_autoindex_knowledge_1", "k")} ON k.id = ids.value`,
    )
    .iterate(idListJson(ids)) as Iterable<{ id: string; title: string; body: string; references_json: string }>;
  for (const { id, title, body, references_json } of rows) {
    const references = decode(CELLS.knowledge.references_json, references_json);
    yield {
      id,
      title,
      body,
      references: references.kind === "unreadable" ? undefined : references.kind === "value" ? references.value : [],
    };
  }
}
