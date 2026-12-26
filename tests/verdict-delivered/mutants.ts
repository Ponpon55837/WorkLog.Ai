// Wrong versions of the change, each one replacement in one source file. MUTANT=<name> runs the tests with it; a name
// whose text is no longer in the file fails, so a mutant cannot quietly test nothing.
import type { Plugin } from "vite";

const REVIEW = "agent-review-service.ts";
const VERDICTS = "agent-verdicts.ts";
const KNOWLEDGE = "knowledge-service.ts";
export const MUTANTS: Record<string, readonly [file: string, from: string, to: string]> = {
  "seen-not-compared": [REVIEW, "if (verdict.seen !== this.seenOf(item))", "if (false)"],
  "seen-on-a-cut-item": [REVIEW, "delete item.seen;", ";"],
  "seen-is-the-old-fingerprint": [
    REVIEW,
    `? (readKnowledgeRevision(this.db, item.item_id) ?? "")`,
    `? item.fingerprint.slice(0, SEEN_LENGTH)`,
  ],
  "candidate-reversal-unseen": [REVIEW, "...(row.decided_at === null ? [] : [row.decided_at]),", ""],
  "archived-is-enough": [REVIEW, "action = standsAsArchivedBy(this.db, knowledgeId, decision)", "action = true"],
  "earlier-version-archived": [
    REVIEW,
    "new Map([[row.id, restoredRow]])).length > 0",
    "new Map([[row.id, restoredRow]])).length < 0",
  ],
  "same-time-is-same-write": [
    VERDICTS,
    "return last.id === verdict.id;",
    `return last.occurred_at === verdict.decided_at;`,
  ],
  "all-audits-count": [VERDICTS, "if (change.to_version > version || change.to_status !== status) continue;", ""],
  "version-alone-names-the-write": [VERDICTS, " || change.to_status !== status) continue", ") continue"],
  "latest-verdict-not-the-rows": [REVIEW, `if (itemKind === "knowledge") return readEffective`, "return readEffective"],
  "decided-item-written-again": [REVIEW, "if (item.outcome) {", "if (false) {"],
  "overturned-item-still-open": [REVIEW, "rows.overturned.has(item.item_id)", "false"],
  "ancestors-not-judged": [
    KNOWLEDGE,
    "this.judgeSupersede(knowledge, input, verdictId)",
    "this.judgeOnlyNamed(knowledge, input, verdictId)",
  ],
  "restore-not-judged": [
    KNOWLEDGE,
    `if (input.status !== "active" || row.status === "active") return confirmed;`,
    "return confirmed;",
  ],
  "not-on-the-list": [KNOWLEDGE, "if (judged?.verdictId) {", "if (false) {"],
  "old-seen-of-a-general-tool": [VERDICTS, "if (review.seen !== readKnowledgeRevision(db, id))", "if (false)"],
  "edit-beside-a-verdict": [KNOWLEDGE, `if (edits || row.status !== "active"`, `if (row.status !== "active"`],
  "confirmation-by-time": [
    KNOWLEDGE,
    "return recorded && latest !== null",
    "return recorded && latest !== null && false",
  ],
};

export function mutant(name: string | undefined): Plugin[] {
  if (!name) return [];
  const [file, from, to] = MUTANTS[name]!;
  return [
    {
      name: `mutant:${name}`,
      enforce: "pre",
      transform(code, id) {
        if (!id.endsWith(`/packages/storage/src/${file}`)) return undefined;
        if (code.split(from).length !== 2) throw new Error(`Mutant ${name}: its text is not in ${file} once.`);
        const only = `
  private judgeOnlyNamed(planned: KnowledgeRecord, input: RecordKnowledgeInput, verdictId: VerdictId | undefined) {
    if (verdictId) return { verdictId };
    const judged = judgeDirectWrite(this.db, input.supersedesId!, [input.supersedesId!], input.review);
    if ("refusal" in judged) return refusedVerdict(judged);
    return judged.verdict ? { verdictId: randomUUID(), direct: true as const } : {};
  }
`;
        const anchor = "  /** What an Agent's replacement would archive, judged before anything is written. */";
        return code.replace(from, to).replace(anchor, name === "ancestors-not-judged" ? only + anchor : anchor);
      },
    },
  ];
}
