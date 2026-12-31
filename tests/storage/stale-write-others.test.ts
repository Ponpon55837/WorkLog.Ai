/*
 * The other writes a person makes over what a screen showed: keeping a fork, reviewing a decision, naming a repository.
 * Each is stored <=> what was shown still stands, and one whose answer was lost is answered as done.
 */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { fingerprintConnection } from "../helpers/database-fingerprint.js";
import { elsewhere, seen } from "../helpers/stale-write-cases.js";
import { expectOutcome, recorded, rule, session, type World } from "../helpers/write-retry-flows.js";

let world: World;

beforeEach(() => {
  const directory = mkdtempSync(join(tmpdir(), "work-intelligence-stale-others-"));
  const root = join(directory, "orchard");
  mkdirSync(root);
  const store = new WorkIntelligenceStore(":memory:");
  const { id: projectId } = store.addProject("Fictional orchard", root);
  store.updateProject(projectId, { status: "tracked" });
  world = { store, root, projectId, directory };
});

afterEach(() => {
  world.store.close();
  rmSync(world.directory, { recursive: true, force: true });
});

/** Runs a write and says whether it left the database as it was. */
function leaves<T>(write: () => T): { answer: T; untouched: boolean } {
  const before = fingerprintConnection(world.store.databaseHandle);
  const answer = write();
  return { answer, untouched: isDeepStrictEqual(fingerprintConnection(world.store.databaseHandle), before) };
}

describe("keeping every rule that replaced one", () => {
  let replaced: string;
  let ruleIds: string[];

  beforeEach(() => {
    replaced = recorded(world, "replaced");
    ruleIds = ["left", "right"].map(
      (key) =>
        expectOutcome(
          world.store.recordKnowledge(rule(world, key, { supersedesId: replaced }), "agent"),
          "knowledge_recorded",
        ).knowledge.id,
    );
  });

  const read = () => ruleIds.map((id) => ({ id, ...seen(world, id) }));
  const keep = (seenRules?: ReturnType<typeof read>) =>
    world.store.keepKnowledgeFork({
      projectRoot: world.root,
      knowledgeId: replaced,
      ruleIds,
      ...(seenRules ? { seenRules } : {}),
    });

  it("is refused when one was rewritten since, and stored for its new words", () => {
    const old = read();
    elsewhere(world, ruleIds[1]!, { body: "Words nobody read." });
    const { answer, untouched } = leaves(() => keep(old));
    expect(answer).toMatchObject({ outcome: "rejected", reason: "fork_changed" });
    expect(untouched).toBe(true);
    expect(keep(read())).toMatchObject({ outcome: "knowledge_fork_kept", duplicate: false });
  });

  it("is refused when the words of one were not shown", () => {
    expect(leaves(() => keep(read().slice(1)))).toMatchObject({
      answer: { outcome: "rejected", reason: "fork_changed" },
      untouched: true,
    });
  });

  it("is not stopped by a later use, another tab's confirmation, or the order of the rules", () => {
    const old = read();
    session(world, "used", 2, { appliedKnowledgeIds: [ruleIds[0]!] });
    elsewhere(world, ruleIds[1]!, { confirm: true });
    expect(keep(old.reverse())).toMatchObject({ outcome: "knowledge_fork_kept", duplicate: false });
  });

  it("is answered as done when its answer was lost and a rule was rewritten since", () => {
    const old = read();
    keep(old);
    elsewhere(world, ruleIds[0]!, { body: "Rewritten later." });
    expect(leaves(() => keep(old))).toMatchObject({
      answer: { outcome: "knowledge_fork_kept", duplicate: true },
      untouched: true,
    });
  });

  it("compares nothing for a caller that says nothing of the words", () => {
    elsewhere(world, ruleIds[0]!, { body: "Rewritten." });
    expect(keep()).toMatchObject({ outcome: "knowledge_fork_kept", duplicate: false });
  });
});
