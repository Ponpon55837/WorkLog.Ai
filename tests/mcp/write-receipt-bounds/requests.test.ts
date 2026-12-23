import { describe } from "vitest";
import { requestCases } from "./requests.js";
import { verifyReceiptBounds } from "./verify.js";

// The second half of ../write-receipt-bounds.test.ts.

describe("a request or import write receipt is at most one Agent answer", () => {
  verifyReceiptBounds(requestCases);
});
