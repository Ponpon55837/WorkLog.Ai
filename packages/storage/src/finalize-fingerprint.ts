import type { ChangedFileProvenance, DiagramContentInput, FinalizeSessionInput } from "@work-intelligence/core";
import { redactNewDiagramSource } from "./diagram-source-redaction.js";
import { redactCallerName, redactFields, redactText, redactValue } from "./secret-redaction.js";
import type { normalizeWorkSummaryDecisions } from "./session-record-codecs.js";
import { requestFingerprint } from "./session-text-writes.js";

/** The text of the request as the write would store it: under the masking the request itself names. */
export interface MaskedRequestText {
  readonly title: string;
  readonly summary: string;
  readonly workSummary: object;
  readonly verification: unknown;
  /** The decisions of the request with the origin each names, which the stored text alone does not tell apart. */
  readonly decisions: ReturnType<typeof normalizeWorkSummaryDecisions>;
}

type Request = Required<FinalizeSessionInput>;
type Canon<K extends keyof Request> =
  "verbatim" | { readonly excluded: string } | ((value: Request[K], masked: MaskedRequestText) => unknown);

/** How each key of a finalize request enters its print. A key added to the request does not compile until it is here. */
const CANON: { readonly [K in keyof Request]: Canon<K> } = {
  projectRoot: { excluded: "addresses the record; the same request from a followed worktree is the same call" },
  idempotencyKey: { excluded: "addresses the record" },
  title: (_value, masked) => masked.title,
  summary: (_value, masked) => masked.summary,
  workSummary: (_value, masked) => ({
    ...masked.workSummary,
    decisions: (masked.workSummary as { decisions?: string[] }).decisions?.map((text, position) => ({
      text,
      origin: masked.decisions[position]?.origin,
    })),
  }),
  verification: (_value, masked) => masked.verification,
  events: (events) => events.map((event) => redactFields(event).value),
  handoffContent: (content) => redactText(content).value,
  diagrams: (diagrams: DiagramContentInput[]) =>
    diagrams.map(({ kind, formatVersion, title, source }) => ({
      kind,
      formatVersion,
      title: redactText(title.trim()).value,
      source: redactNewDiagramSource(source, kind).value,
    })),
  agentModel: (model) => redactCallerName(model)?.value,
  changedFilesProvenance: (provenance: ChangedFileProvenance[]) =>
    provenance.map((entry) => ({ ...entry, references: redactValue(entry.references).value })),
  // The revision a selection is made against is a precondition of the write, not content of it.
  privateSelection: (selection) => selection.blocks,
  externalSessionId: "verbatim",
  handoffPath: "verbatim",
  changedFiles: "verbatim",
  baselineChangedFiles: "verbatim",
  baselineReEditedFiles: "verbatim",
  changedFileChanges: "verbatim",
  git: "verbatim",
  startedAt: "verbatim",
  completedAt: "verbatim",
  parentSessionId: "verbatim",
  relatedSessionIds: "verbatim",
  appliedKnowledgeIds: "verbatim",
  contradictedKnowledgeIds: "verbatim",
  maintainedKnowledgePages: "verbatim",
  resolvedOutstandingItemIds: "verbatim",
  supersededOutstandingItemIds: "verbatim",
};

/**
 * What tells one finalize call from another under the same idempotencyKey:
 *
 *   print(q) = hash([k, CANON[k](q[k])] for every key k the request sends and CANON does not exclude, in name order)
 *
 * It reads the request alone, never the context, the checkout or the database, so a request sent again as it was is the
 * same call whatever happened in between. Its text is the masked text, so it holds nothing the store would not. The
 * values are compared as sent: a path or a commit written another way is another call.
 */
export function finalizeFingerprint(input: FinalizeSessionInput, masked: MaskedRequestText): string {
  const parts = (Object.keys(CANON) as Array<keyof Request>).sort().flatMap((key) => {
    const value = input[key];
    const canon = CANON[key] as Canon<typeof key>;
    if (value === undefined || (typeof canon === "object" && "excluded" in canon)) return [];
    const print =
      canon === "verbatim" ? value : (canon as (v: unknown, m: MaskedRequestText) => unknown)(value, masked);
    return [[key, print]];
  });
  return requestFingerprint(parts);
}
