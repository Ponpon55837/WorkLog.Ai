/*
 * The keys that find a Knowledge by a path its `appliesTo` may cover (#612). They only narrow: every candidate still runs
 * the matcher. For a stored entry P and a path Q, both normalized, `appliesToStrength(P, Q) > 0` implies one of
 *   - P's anchor, its last whole segment without a wildcard, is a segment of Q (P is a glob, or a run of Q's segments);
 *   - P has no such segment, so its anchor is the empty text, which every lookup asks for;
 *   - Q is a run of P's segments that ends before P does, so Q's last segment is one of P's `inside` ones.
 * Both sides take the same two steps in this order: `normalizePath` (which lowercases), then NFC of each segment. The
 * matcher compares without NFC, so the second step only adds candidates: equal segments stay equal.
 * Entries are keyed without a project (`normalizePath(raw)`), so a renamed or moved project changes no key. Within a
 * project `normalizePath` also cuts a leading root or name C off P. An anchor cut off with it was C's own anchor, since
 * nothing after it had one, so a lookup asks for the anchor of every C too.
 */
import { isAppliesToGlob } from "@work-intelligence/core";
import { pathHash } from "./projector/path-hash.js";
import { normalizePath, type PathContext } from "./search-text.js";

type KeyKind = "anchor" | "inside";

/** What a key is the hash of: `pathHash` of the kind and the segment. */
const termOf = (kind: KeyKind, segment: string): string => `${kind}\0${segment.normalize("NFC")}`;

const keyOf = (term: string): number => {
  const end = term.indexOf("\0");
  return pathHash(term.slice(0, end), term.slice(end + 1));
};

export function segmentsOf(path: string): string[] {
  return path.split("/").filter(Boolean);
}

function anchorOf(segments: readonly string[]): string {
  return segments.filter((segment) => !isAppliesToGlob(segment)).at(-1) ?? "";
}

/**
 * The segments one entry, already normalized, is found by, for a caller that holds both sides in memory; undefined for
 * an entry that is empty. A path finds it when `anchor` is empty or one of its segments, or its last is one of `inside`.
 */
export function appliesToEntrySegments(pattern: string): { anchor: string; inside: readonly string[] } | undefined {
  const segments = segmentsOf(pattern);
  if (segments.length === 0) return undefined;
  // The segments after the last wildcard one, whatever comes before: the wildcard may be in a root that is cut off.
  const inside = segments.slice(segments.map(isAppliesToGlob).lastIndexOf(true) + 1, -1);
  return { anchor: anchorOf(segments), inside };
}

/** The keys of one stored entry; none for an entry that is empty once normalized. O(its length). */
export function appliesToEntryKeys(raw: string): number[] {
  const entry = appliesToEntrySegments(normalizePath(raw));
  if (!entry) return [];
  const terms = [termOf("anchor", entry.anchor), ...entry.inside.map((segment) => termOf("inside", segment))];
  return [...new Set(terms)].map(keyOf);
}

/** The keys to seek for paths already normalized: at most one per segment, one per path and one per root or name. */
export function appliesToLookupKeys(paths: readonly string[], contexts: readonly PathContext[]): number[] {
  const anchors = new Set([""]);
  const inside = new Set<string>();
  for (const { name, rootPath } of contexts) {
    for (const cut of [name, rootPath]) anchors.add(anchorOf(segmentsOf(cut.replace(/\\/g, "/").toLowerCase())));
  }
  for (const path of paths) {
    const segments = segmentsOf(path);
    for (const segment of segments) anchors.add(segment);
    if (segments.length > 0) inside.add(segments.at(-1)!);
  }
  return [
    ...[...anchors].map((segment) => termOf("anchor", segment)),
    ...[...inside].map((segment) => termOf("inside", segment)),
  ].map(keyOf);
}
