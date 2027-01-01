// Red team of #747: what the comparison of a person's write takes, and what it grows with.
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { vmStepsAvailable } from "../../../packages/storage/src/query/read-probe.js";
import { WorkIntelligenceStore } from "../../../packages/storage/src/index.js";
import { observeReads } from "../../helpers/observe-reads.js";
import { elsewhere, seen } from "../../helpers/stale-write-cases.js";
import { expectOutcome, recorded, session, type World } from "../../helpers/write-retry-flows.js";
import { makeTemporaryDirectory } from "../../helpers/temporary-directory.js";

const worlds: World[] = [];
afterEach(() => {
  for (const { store, directory } of worlds.splice(0)) {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

/** One rule edited `edits` times and one Session, among `others` more of each. */
function world(others: number, edits = 1) {
  const directory = makeTemporaryDirectory("rt-stale-write-");
  const root = join(directory, "orchard");
  mkdirSync(root);
  const store = new WorkIntelligenceStore(":memory:");
  const { id: projectId } = store.addProject("Fictional orchard", root);
  store.updateProject(projectId, { status: "tracked" });
  const made: World = { store, root, projectId, directory };
  worlds.push(made);
  const id = recorded(made, "rule");
  for (let edit = 0; edit < edits; edit += 1) elsewhere(made, id, { body: `Words ${edit}.` });
  const { id: sourceSessionId, itemIds } = session(made, "mine");
  for (let other = 0; other < others; other += 1) {
    recorded(made, `other-${other}`);
    session(made, `other-${other}`);
  }
  return { made, id, sourceSessionId, itemIds };
}

function stepsOf(made: World, run: () => { outcome: string }, outcome: string): number {
  const { result, reads } = observeReads(made.store.databaseHandle, run);
  expect(result.outcome).toBe(outcome);
  return reads.reduce((sum, read) => sum + (read.vmSteps ?? 0), 0);
}

function costs(others: number, edits?: number) {
  const { made, id, sourceSessionId, itemIds } = world(others, edits);
  const target = { projectRoot: made.root, knowledgeId: id };
  const old = seen(made, id);
  elsewhere(made, id, { body: "Words nobody read." });
  const write = { ...target, confirm: true, basedOn: old, operationId: "11111111-1111-4111-8111-111111111111" };
  const { store } = made;
  const refused = stepsOf(made, () => store.updateKnowledgeByPerson(write), "version_conflict");
  const now = { ...write, basedOn: seen(made, id) };
  const first = stepsOf(made, () => store.updateKnowledgeByPerson(now), "knowledge_updated");
  const again = stepsOf(made, () => store.updateKnowledgeByPerson(now), "knowledge_updated");
  const listed = expectOutcome(
    store.listOutstandingItems({ projectRoot: made.root, sourceSessionId }),
    "outstanding_items",
  );
  const versions = Object.fromEntries(listed.items.map((item) => [item.id, item.version]));
  const items = stepsOf(
    made,
    () =>
      store.batchUpdateOutstandingItemStatus({
        itemIds,
        status: "completed",
        expectedStatus: "pending",
        versions: Object.fromEntries(itemIds.map((itemId) => [itemId, versions[itemId]!])),
      }),
    "outstanding_items_updated",
  );
  return { refused, first, again, items };
}

describe.runIf(vmStepsAvailable())("the steps of a person's write", () => {
  it("of a refusal, a resend and a batch of items do not grow with other records", () => {
    const [few, many] = [costs(10), costs(100)];
    console.info("other records 10, 100:", few, many);
    for (const write of ["refused", "again", "items"] as const)
      expect(many[write] / few[write], write).toBeLessThan(1.25);
  });

  it("of a refusal and a resend do not grow with the record's own history", () => {
    const [few, many] = [costs(1, 5), costs(1, 50)];
    console.info("own edits 5, 50:", few, many);
    for (const write of ["refused", "again"] as const) expect(many[write] / few[write], write).toBeLessThan(1.25);
  });
});
