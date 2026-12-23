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
  work_request_knowledge_page_update: {
    measured: 535_281,
    reason: "answers with the stored page",
  },
  work_save_knowledge_page: {
    measured: 537_958,
    reason: "a whole-page save answers with the page; refusals repeat the unknown ids",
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
