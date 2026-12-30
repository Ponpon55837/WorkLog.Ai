// The rules of the random histories over more records than any first page or list of a report shows.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  agentReportFrameLength,
  agentSourceWeight,
  toAgentReport,
} from "../../packages/storage/src/report-agent-view.js";
import { holdClock, tick } from "../helpers/page-request-world.js";
import {
  checkFile,
  checkReport,
  checkSavedReports,
  checkSessionLists,
  PERIOD,
  sharedFacts,
  StackComputer,
  STATUSES,
} from "../helpers/stack-history.js";

beforeEach(holdClock);
afterEach(() => vi.useRealTimers());

const RECORDS = 330;

/** The report as `work_get_report` answers it, page after page. */
function readAsAgent(on: StackComputer, maxCharacters: number) {
  const pages: ReturnType<typeof toAgentReport>[] = [];
  let cursor: string | undefined;
  do {
    const read = on.store.getReportSources({
      ...PERIOD,
      projectId: on.projectId,
      language: "en-US",
      limit: 100,
      budget: {
        capacity: maxCharacters,
        frame: (frame) => agentReportFrameLength(frame, maxCharacters, on.store.sessionSources()),
        weigh: agentSourceWeight,
      },
      ...(cursor ? { cursor } : {}),
    });
    if (read.outcome !== "report_sources") throw new Error(read.outcome);
    const page = toAgentReport(read, maxCharacters, on.store.sessionSources());
    pages.push(page);
    cursor = "nextCursor" in page.completeness ? page.completeness.nextCursor : undefined;
  } while (cursor);
  return pages;
}

function checkAgentReport(on: StackComputer): void {
  const live = on.sessions().filter((row) => row.voided_at === null);
  const finished = live.filter((row) => row.status !== "in_progress").map(({ id }) => id);
  const pages = readAsAgent(on, 24_000);
  expect(pages.length).toBeGreaterThan(1);
  expect(pages.flatMap((page) => page.sessions.map((session) => ("id" in session ? session.id : "?")))).toEqual(
    finished,
  );
  const [first] = pages;
  if (!first || first.outcome !== "report") throw new Error("no report");
  expect(first.totals.sessions).toBe(finished.length);
  expect(first.inProgress.total).toBe(live.length - finished.length);
}

function check(on: StackComputer): void {
  checkAgentReport(on);
  checkReport(on);
  checkSessionLists(on);
  checkSavedReports(on);
}

it("keeps totals, lists, reports and files whole past every limit, through void, restore, delete and import", () => {
  const on = StackComputer.first();
  let previous: string | undefined;
  for (let index = 0; index < RECORDS; index += 1) {
    if (index % 3 === 0) tick();
    const made = on.store.finalizeSession({
      projectRoot: on.root,
      idempotencyKey: `call-${index}`,
      title: `Work ${index}`,
      summary: "Fictional.",
      changedFiles: [`src/${index % 7}.ts`],
      verification: { status: STATUSES[index % STATUSES.length]! },
      ...(previous && index % 5 === 0 ? { parentSessionId: previous } : {}),
    });
    if (made.outcome !== "finalized") throw new Error(made.outcome);
    previous = made.session.id;
  }
  check(on);
  on.writeReport("Long");
  checkSavedReports(on);

  const some = on.sessions().filter((_, index) => index % 4 === 0);
  for (const { id } of some) on.store.setSessionVoid({ sessionId: id, voided: true, reason: "Fictional." });
  check(on);
  for (const { id } of some.slice(0, 40)) on.store.setSessionVoid({ sessionId: id, voided: false });
  for (const { id } of some.slice(40, 60)) on.store.deleteSession(id);
  check(on);

  const other = StackComputer.after(on);
  check(other);
  expect(sharedFacts(other)).toEqual(sharedFacts(on));
  expect(on.take(other.file(), other.root).changed).toBe(false);
  checkFile(other);
}, 120_000);
