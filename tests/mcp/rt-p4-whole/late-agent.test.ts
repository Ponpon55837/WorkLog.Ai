// An Agent has read a record and sends its answer after a person, here or by a file, decided something else.
import { describe, expect, it } from "vitest";
import {
  editSession,
  entryComputer,
  tick,
  workSummary,
  type Answered,
  type EntryComputer,
} from "../../helpers/entry-computer.js";
import { both, bring, HUMAN, kinds, type Kind } from "./kinds.js";

interface LateAnswer {
  kind: Kind;
  /** The Agent reads; what it returns sends the answer. */
  read(c: EntryComputer, id: string): Promise<() => Promise<Answered>>;
  /** What the Agent is told. */
  told: object;
}

const ANSWERS: Record<string, LateAnswer> = {
  "a cleanup proposal": {
    kind: kinds.item,
    async read(c, itemId) {
      const evidence = await c.finalize("evidence");
      const ask = { projectRoot: c.root, idempotencyKey: "cleanup" };
      const { request } = await c.agent("work_request_outstanding_cleanup", ask);
      await c.agent("work_get_outstanding_cleanup_context", { requestId: request.id });
      const proposal = { itemId, status: "completed", reason: "Painted.", evidenceSessionIds: [evidence] };
      return () =>
        c.agent("work_submit_outstanding_cleanup_proposals", {
          requestId: request.id,
          idempotencyKey: "verdict",
          examinedItemIds: [itemId],
          proposals: [proposal],
        });
    },
    told: { outcome: "rejected", reason: "stale_proposal" },
  },
  "a verdict on a decision": {
    kind: kinds.decision,
    async read(c, itemId) {
      const ask = { projectRoot: c.root, idempotencyKey: "review" };
      const { request } = await c.agent("work_request_agent_review", ask);
      const { items } = await c.agent("work_get_agent_review_context", { requestId: request.id });
      const { seen } = items.find(({ id }: Answered) => id === itemId);
      const verdict = { itemKind: "decision", itemId, verdict: "reject", reason: "The shed is gone.", seen };
      return () =>
        c.agent("work_submit_agent_review_verdicts", {
          requestId: request.id,
          idempotencyKey: "verdict",
          verdicts: [verdict],
        });
    },
    told: { results: { skipped_reviewed: [0] } },
  },
  "a page": {
    kind: kinds.page,
    async read(c, id) {
      const { slug, sections } = await kinds.page.open(c, id);
      const { reviewToken } = await c.agent("work_get_knowledge_page_context", { projectRoot: c.root, slug });
      const save = { projectRoot: c.root, slug, idempotencyKey: "late", reviewToken, sections };
      return () => c.agent("work_save_knowledge_page", save);
    },
    told: { outcome: "version_conflict" },
  },
};

describe.each(["here", "on another computer"])("a person decided %s after the Agent read it", (where) => {
  /** `decide` on the computer the person sits at, and its file brought here. */
  async function decided(c: EntryComputer, decide: (at: EntryComputer) => Promise<unknown>): Promise<void> {
    const at = where === "here" ? c : await entryComputer({ tracked: false });
    if (at !== c) await bring(c, at, "bundle");
    tick();
    await decide(at);
    if (at !== c) expect(await bring(at, c, "bundle")).toEqual([]);
    tick();
  }

  it.each(Object.entries(ANSWERS))(
    "%s does not replace what the person decided",
    async (_name, { kind, read, told }) => {
      const c = await entryComputer();
      const id = await kind.make(c);
      tick();
      const answer = await read(c, id);
      await decided(c, async (at) => kind.save(at, id, await kind.open(at, id), "person"));
      expect(await answer()).toMatchObject(told);
      expect(await kind.read(c, id)).toEqual(both(kind.saved));
    },
  );

  it("the finished work keeps the person's words in its history, and says that it replaced them", async () => {
    const c = await entryComputer();
    const id = await c.finalize("work", { verification: { status: "in_progress" } });
    await decided(c, (at) => editSession(at, id, { summary: HUMAN }));
    const finished = await c.agent("work_finalize_session", {
      projectRoot: c.root,
      idempotencyKey: "work",
      title: "Work",
      summary: "Done.",
      changedFiles: [],
      verification: { status: "passed" },
      ...workSummary({}),
    });
    expect(finished.replaced).toEqual({ items: [{ field: "summary" }] });
    const { session, events } = await c.person("GET", `/sessions/${id}`);
    expect(session.summary).toBe("Done.");
    expect(events.map(({ details }: Answered) => details?.previous)).toContain(HUMAN);
  });
});
