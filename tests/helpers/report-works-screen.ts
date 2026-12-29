import {
  emptyReportPresentation,
  type ReportPresentation,
  type ReportPresentationState,
  type ReportSummary,
  type ReportWork,
  type ReportWorks,
} from "../../packages/core/src/index.js";
import { presentationOf, summaryOf } from "./report-summary-fixture.js";

const work = (ordinal: number, changes: Partial<ReportWork>): ReportWork => ({
  ordinal,
  state: "done",
  verification: "passed",
  leftCount: 0,
  laterUnread: false,
  later: [],
  openItems: [],
  openItemsOmitted: 0,
  gaps: [],
  gapCount: 0,
  earlierGaps: [],
  earlierGapCount: 0,
  files: [],
  fileCount: 0,
  projectName: "Bay Books",
  ...changes,
});

/** The sources each work of the fictional report cites. */
export const WORK_SOURCES = [["w0-a", "w0-b"], ["w1-a"], ["w2-a"], ["w3-a"], ["w4-a", "w4-b"], ["w5-a"], ["w6-a"]];

/** A fictional report with one work in each state and every kind of count the backend gives. */
export function screenWorks(changes: Partial<ReportWorks> = {}): ReportWorks {
  return {
    works: [
      work(0, {
        state: "in_progress",
        verification: "in_progress",
        openItems: ["Write the returns page"],
        openItemsOmitted: 4,
        branch: "returns-page",
        files: ["src/returns.ts", "src/refund.ts"],
        fileCount: 5,
      }),
      work(1, {
        since: { title: "Sign-in fixed", when: "new", then: "failed" },
        later: [
          { sessionId: "later-1", title: "Sign-in fixed", verification: "passed", when: "new" },
          { sessionId: "w1-a", title: "Record w1-a", verification: "failed", when: "changed" },
        ],
      }),
      work(2, { state: "failure_left", leftCount: 2 }),
      work(3, { state: "open", verification: "partial", continuedIn: 4, gaps: ["Phone not tried"], gapCount: 3 }),
      work(4, {}),
      work(5, { state: "unknown", laterUnread: true }),
      work(6, { state: "failed", verification: "failed", earlierGaps: ["Old till not tried"], earlierGapCount: 1 }),
    ],
    others: [
      {
        sessionId: "other-1",
        title: "Record other-1",
        projectName: "Bay Books",
        verification: "failed",
        next: { title: "Stock count redone", verification: "passed" },
        state: "done",
        leftCount: 0,
        openItems: 0,
      },
      {
        sessionId: "other-2",
        title: "Record other-2",
        projectName: "Bay Cafe",
        verification: "passed",
        state: "unknown",
        leftCount: 0,
        openItems: 2,
        continuedIn: 4,
      },
    ],
    othersOmitted: [{ projectName: "Bay Cafe", count: 5, unfinished: 1 }],
    voided: 2,
    unreadable: 3,
    unhandled: [{ sessionTitle: "Record other-2", text: "Order new cups" }],
    unhandledOmitted: 6,
    sourceCount: 21,
    laterCount: 9,
    laterUnknown: false,
    readAt: "2026-09-20T01:02:03.000Z",
    ...changes,
  };
}

export function screenSummary(changes: Partial<ReportSummary> = {}): ReportSummary {
  return summaryOf(
    WORK_SOURCES.map((sources, index) => ({
      title: index === 2 ? "Prices | labels" : `Work ${index}`,
      detail: `What work ${index} did.`,
      sourceSessionIds: sources,
    })),
    WORK_SOURCES.flat(),
    {
      decisions: [
        { title: "Refund to the card", detail: "Cash was miscounted.", sourceSessionIds: ["w0-a"] },
        { title: "One till for both shops", detail: "Two were out of step.", sourceSessionIds: ["w1-a", "w3-a"] },
      ],
      ...changes,
    },
  );
}

export function screenPresentation(
  works: ReportWorks,
  state: Partial<ReportPresentationState> = {},
): ReportPresentation {
  return presentationOf({ works, state: { ...emptyReportPresentation(), ...state } });
}
