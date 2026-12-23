import { describe, expect, it } from "vitest";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { connect, writeOperations } from "./write-receipt-bounds/harness.js";
import { knowledgeCases } from "./write-receipt-bounds/knowledge.js";
import { requestCases } from "./write-receipt-bounds/requests.js";
import { reviewCases } from "./write-receipt-bounds/reviews.js";
import { sessionCases } from "./write-receipt-bounds/sessions.js";
import { verifyReceiptBounds, type KnownExcess } from "./write-receipt-bounds/verify.js";

// Invariant: for every write operation and every legal input, max(T, S) ≤ AGENT_ANSWER_CHARACTERS.
// This file measures Sessions, Knowledge and reviews; write-receipt-bounds/requests.test.ts measures the requests and
// the handoff import, apart so that each file stays under a minute.

const CASES = [...sessionCases, ...knowledgeCases, ...reviewCases];

/** Operations whose bound another test holds, over every value, not only the largest input. */
const MEASURED_ELSEWHERE: Readonly<Record<string, string>> = {
  work_finalize_session: "finalize-receipt-bound.test.ts (at most 2,000 characters)",
};

/**
 * The operations whose receipt is over the limit today, each with its largest measured size. This list only shrinks:
 * a row that now fits fails, and so does an operation over the limit without a row.
 */
const KNOWN_EXCEEDS: Readonly<Record<string, KnownExcess>> = {
  work_update_session_metadata: {
    measured: 484_490,
    reason: "echoes the merged changedFiles and lists every unknown Knowledge id",
  },
  work_update_session_summary: {
    measured: 120_013,
    reason: "echoes the stored summary when redaction changed it",
  },
  work_update_session_work_summary: {
    measured: 395_205,
    reason: "echoes every section redaction changed",
  },
  work_void_session: {
    measured: 985_698,
    reason: "answers with the whole stored Session",
  },
  work_link_sessions: {
    measured: 133_483,
    reason: "lists every link of the Session with titles; grows with the stored links",
  },
  work_resolve_outstanding_items: {
    measured: 1_442_422,
    reason: "repeats the sent ids and lists each unknown one again with its reason",
  },
  work_void_evidence: {
    measured: 24_925,
    reason: "answers with the whole evidence record",
  },
  work_attach_diagram: {
    measured: 96_758,
    reason: "answers with the whole diagram, source included",
  },
  work_record_knowledge: {
    measured: 195_504,
    reason: "answers with the whole Knowledge record",
  },
  work_update_knowledge: {
    measured: 195_494,
    reason: "answers with the whole Knowledge record",
  },
  work_get_knowledge_candidate_context: {
    measured: 3_658_357,
    reason: "ten Sessions with every text, no answer budget",
  },
  work_submit_knowledge_candidates: {
    measured: 1_405_923,
    reason: "answers with every stored candidate",
  },
  work_request_knowledge_page_update: {
    measured: 535_281,
    reason: "answers with the stored page",
  },
  work_save_knowledge_page: {
    measured: 537_958,
    reason: "a whole-page save answers with the page; refusals repeat the unknown ids",
  },
  work_submit_outstanding_cleanup_proposals: {
    measured: 700_112,
    reason: "lists every item and evidence id pair it refuses",
  },
  work_submit_agent_review_verdicts: {
    measured: 63_951,
    reason: "repeats each item id that is not in the request",
  },
};

describe("every write operation has a receipt measurement", () => {
  it("covers exactly the operations the write dispatchers serve", async () => {
    const store = new WorkIntelligenceStore(":memory:");
    const client = await connect(store);
    const served = [...(await writeOperations(client)).keys()].sort();
    await client.close();
    store.close();
    const measured = [...CASES, ...requestCases].map((entry) => entry.operation);
    expect([...measured, ...Object.keys(MEASURED_ELSEWHERE)].sort()).toEqual(served);
  });
});

describe("a Session, Knowledge or review write receipt is at most one Agent answer", () => {
  verifyReceiptBounds(CASES, KNOWN_EXCEEDS);
});
