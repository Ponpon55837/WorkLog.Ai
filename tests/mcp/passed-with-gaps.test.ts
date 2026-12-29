// A pass that names gaps never reads as a whole one: every answer that lists a Session's status marks it (#659).
import { expect, it } from "vitest";
import { buildProjections } from "../helpers/build-projections.js";
import { entryComputer, tick, workSummary, type Answered, type EntryComputer } from "../helpers/entry-computer.js";

const GAPS = ["The import was not tried."];
const PATH = "src/orchard.ts";

/** What each answer says of each Session: its status and, where there is one, the mark or the gaps beside it. */
function saidOf(answer: Answered): Record<string, string[]> {
  const said: Record<string, Set<string>> = {};
  const walk = (value: unknown, owner: string): void => {
    if (Array.isArray(value)) return value.forEach((item) => walk(item, owner));
    if (value === null || typeof value !== "object") return;
    const row = value as Answered;
    const title = typeof row.title === "string" ? row.title : typeof row.label === "string" ? row.label : owner;
    const status = [row.verificationStatus, row.verification, row.status].find(
      (text) => text === "passed" || text === "failed",
    );
    const beside = row.partiallyVerified === true || Array.isArray(row.gaps) ? "+gaps" : "";
    if (status) (said[title] ??= new Set()).add(`${status}${beside}`);
    Object.values(row).forEach((item) => walk(item, title));
  };
  walk(answer, "?");
  return Object.fromEntries(Object.entries(said).map(([title, words]) => [title, [...words]]));
}

async function orchard(): Promise<{ c: EntryComputer; ids: Record<string, string> }> {
  const c = await entryComputer();
  const ids: Record<string, string> = {};
  for (const [key, verification] of Object.entries({
    "with-gaps": { status: "passed", gaps: GAPS },
    whole: { status: "passed" },
    "none-left": { status: "passed", gaps: [] },
    failed: { status: "failed" },
  })) {
    const lists = workSummary({ outcomes: ["Pruned"], nextSteps: ["Check the drip lines"] });
    ids[key] = await c.finalize(key, { changedFiles: [PATH], ...lists, verification });
    tick();
  }
  buildProjections(c.store);
  return { c, ids };
}

it("marks the pass with gaps, and it alone, in every answer that lists a status", async () => {
  const { c, ids } = await orchard();
  const root = { projectRoot: c.root };
  await c.agent("work_request_outstanding_cleanup", root);
  const { request } = await c.agent("work_request_report_synthesis", { ...root, period: "week" });
  const answers = {
    list: await c.agent("work_list_sessions", root),
    "list across projects": await c.agent("work_list_sessions", {}),
    context: await c.agent("work_get_context", root),
    search: await c.agent("work_search", { ...root, q: "Synthetic work" }),
    history: await c.agent("work_get_file_history", { ...root, paths: [PATH] }),
    graph: await c.agent("work_get_graph", root),
    report: await c.agent("work_get_report", { ...root, period: "week" }),
    synthesis: await c.agent("work_get_report_context", { requestId: request.id }),
    cleanup: await c.agent("work_get_outstanding_cleanup_context", root),
  };
  // A cleanup lists the Sessions after the first item's own.
  const { "Work with-gaps": first, ...later } = {
    "Work with-gaps": ["passed+gaps"],
    "Work whole": ["passed"],
    "Work none-left": ["passed"],
    "Work failed": ["failed"],
  };
  for (const [name, answer] of Object.entries(answers))
    expect(saidOf(answer), name).toEqual(name === "cleanup" ? later : { "Work with-gaps": first, ...later });

  const path = (key: string) =>
    c.agent("work_get_graph_path", { from: `session:${ids[key]}`, to: `session:${ids.failed}` });
  expect(saidOf(await path("with-gaps"))["Work with-gaps"]).toEqual(["passed+gaps"]);
  expect(saidOf(await path("whole"))["Work whole"]).toEqual(["passed"]);
});

it("marks a later Session of a cleanup, and the receipts of what was written", async () => {
  const { c, ids } = await orchard();
  await c.finalize("later", { verification: { status: "passed", gaps: GAPS } });
  tick();
  await c.agent("work_request_outstanding_cleanup", { projectRoot: c.root });
  const cleanup = await c.agent("work_get_outstanding_cleanup_context", { projectRoot: c.root });
  expect(saidOf(cleanup)["Work later"]).toEqual(["passed+gaps"]);

  const rename = (key: string) => c.agent("work_update_session_title", { sessionId: ids[key], title: `Row ${key}` });
  expect((await rename("with-gaps")).session).toMatchObject({ verificationStatus: "passed", partiallyVerified: true });
  expect((await rename("whole")).session).not.toHaveProperty("partiallyVerified");
  const finalize = (verification: object, key: string) =>
    c.agent("work_finalize_session", {
      projectRoot: c.root,
      idempotencyKey: key,
      title: "Work again",
      summary: "Synthetic.",
      changedFiles: [],
      verification,
      ...workSummary({}),
    });
  expect((await finalize({ status: "passed", gaps: GAPS }, "r1")).session.partiallyVerified).toBe(true);
  expect((await finalize({ status: "failed", gaps: GAPS }, "r2")).session).not.toHaveProperty("partiallyVerified");
});
