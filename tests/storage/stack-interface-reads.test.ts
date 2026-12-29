// What the reads at the seams of the stack cost when their answer stays the same and everything around it grows tenfold.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { holdClock, tick } from "../helpers/page-request-world.js";
import { observeReads } from "../helpers/observe-reads.js";
import { PERIOD, StackComputer } from "../helpers/stack-history.js";

beforeEach(holdClock);
afterEach(() => vi.useRealTimers());

/** One waiting request, one imported Session under `k` and a report of it: the same answers whatever `around` adds. */
function world() {
  const from = StackComputer.first();
  const finalize = (on: StackComputer, idempotencyKey: string) =>
    on.store.finalizeSession({
      projectRoot: on.root,
      idempotencyKey,
      title: "Prune the pear tree",
      summary: "Fictional.",
      changedFiles: ["src/a.ts"],
      verification: { status: "passed" },
    });
  finalize(from, "k");
  const on = StackComputer.after(from);
  const target = { projectRoot: on.root, slug: "architecture" };
  on.store.requestKnowledgePageUpdate(target);
  on.writeReport("Report");
  const other = on.store.addProject("Elm", `${on.root}/../elm`).id;
  const page = on.page("architecture")!;
  let made = 0;
  /** `count` answered requests of the page, and as many Sessions and deletions of another project outside the report. */
  const around = (count: number) => {
    const columns = on
      .all<{ name: string }>("SELECT name FROM pragma_table_xinfo('sessions') WHERE hidden = 0")
      .map(({ name }) => name)
      // Assigned by the database.
      .filter((name) => !["walk_seq", "change_seq", "content_seq"].includes(name));
    for (const last = made + count; made < last; made += 1) {
      const id = `around-${made}`;
      const own: Record<string, string> = {
        id: `'${id}'`,
        project_id: `'${other}'`,
        idempotency_key: `'record:${id}'`,
        first_idempotency_key: `'k'`,
        completed_at: "'2029-01-01T00:00:00.000Z'",
      };
      on.db.exec(
        `INSERT INTO sessions (${columns.join(", ")}) SELECT ${columns.map((name) => own[name] ?? name).join(", ")}
           FROM sessions WHERE project_id = '${on.projectId}' LIMIT 1`,
      );
      on.db
        .prepare(
          `INSERT INTO knowledge_page_update_requests (id, page_id, project_id, requested_at, answered_by)
           VALUES (?, ?, ?, '2029-01-01T00:00:00.000Z', 'checked:x')`,
        )
        .run(id, page.id, on.projectId);
    }
    on.db.exec("ANALYZE");
  };
  const summaryId = on.reports[0]!.summaryId;
  const actions: Record<string, () => unknown> = {
    "pages with what waits on them": () => on.store.listKnowledgePages({ projectRoot: on.root }),
    "the page an Agent reads": () => on.store.getKnowledgePageContext(target),
    "the waiting list": () => on.store.getAttention({ projectId: on.projectId, kind: "knowledge_page", limit: 100 }),
    "a call under a key made elsewhere": () => finalize(on, "k"),
    "the report on the Web": () => on.store.getReportPage({ ...PERIOD, projectId: on.projectId, language: "en-US" }),
    "the works of a report": () => on.store.getReportPresentation(summaryId),
  };
  return { on, around, actions };
}

it("costs the same when everything around the answer grows tenfold", () => {
  const { on, around, actions } = world();
  const costs = () =>
    Object.fromEntries(
      Object.entries(actions).map(([name, action]) => {
        tick(0);
        const { reads } = observeReads(on.db, action);
        return [name, { statements: reads.length, steps: reads.reduce((sum, { vmSteps }) => sum + (vmSteps ?? 0), 0) }];
      }),
    );
  around(40);
  costs();
  const small = costs();
  around(360);
  costs();
  const large = costs();
  if (process.env.WI_STACK_HISTORIES) console.log(JSON.stringify({ small, large }, null, 1));
  for (const name of Object.keys(actions)) {
    expect(large[name]!.statements, name).toBe(small[name]!.statements);
    expect(large[name]!.steps, name).toBeLessThanOrEqual(small[name]!.steps * 1.2);
  }
});
