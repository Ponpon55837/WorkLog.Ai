import { describe, expect, it } from "vitest";
import {
  isCoveringLevel,
  isElsewhereLevel,
  isElsewhereStatus,
  isPacingLevel,
  isUnendedLevel,
  isWorkableLevel,
  isWorkableStatus,
  openRequestStatuses,
  requestStatuses,
  requestStatusLevel,
  type RequestStatusLevel,
} from "../../packages/core/src/index.js";

const LEVELS: RequestStatusLevel[] = [-1, 0, 1, 2];

describe("what a status of a request means", () => {
  it("is decided by its level alone", () => {
    const accepted = (accepts: (level: RequestStatusLevel) => boolean) => LEVELS.filter(accepts);
    expect(accepted(isWorkableLevel)).toEqual([0]);
    expect(accepted(isElsewhereLevel)).toEqual([-1]);
    expect(accepted(isCoveringLevel)).toEqual([0, 2]);
    expect(accepted(isPacingLevel)).toEqual([0, 1, 2]);
    expect(accepted(isUnendedLevel)).toEqual([-1, 0]);
  });

  it("differs by table where a failure can be tried again", () => {
    expect(isWorkableStatus("agent_review_requests", "failed")).toBe(true);
    expect(isWorkableStatus("report_synthesis_requests", "failed")).toBe(false);
  });

  it("accepts no status the table does not hold", () => {
    expect(requestStatusLevel("report_synthesis_requests", "elsewhere")).toBeUndefined();
    expect(isElsewhereStatus("report_synthesis_requests", "elsewhere")).toBe(false);
    expect(isElsewhereStatus("agent_review_requests", "elsewhere")).toBe(true);
    expect(isWorkableStatus("agent_review_requests", "unheard-of")).toBe(false);
  });

  it("lists a table's statuses in their order, all or those accepted", () => {
    expect(requestStatuses("outstanding_cleanup_requests")).toEqual([
      "pending",
      "awaiting_review",
      "completed",
      "cancelled",
      "elsewhere",
    ]);
    expect(openRequestStatuses("agent_review_requests")).toEqual(["pending", "processing", "failed"]);
  });
});
