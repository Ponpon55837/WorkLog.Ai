import { describe } from "vitest";
import { requestCases } from "./requests.js";
import { verifyReceiptBounds, type KnownExcess } from "./verify.js";

// The second half of ../write-receipt-bounds.test.ts; the rules of the list are the same: it only shrinks.

const KNOWN_EXCEEDS: Readonly<Record<string, KnownExcess>> = {
  work_import_handoffs: {
    measured: 1_053_844,
    reason: "answers with every imported record, skipped file and sent path",
  },
};

describe("a request or import write receipt is at most one Agent answer", () => {
  verifyReceiptBounds(requestCases, KNOWN_EXCEEDS);
});
