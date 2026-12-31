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

describe("reviewing a decision", () => {
  let decisionId: string;

  beforeEach(() => {
    decisionId = session(world, "source").decisionIds[0]!;
  });

  const review = (reviewStatus: "confirmed" | "rejected", expectedStatus?: "pending" | "confirmed" | "rejected") =>
    world.store.reviewSessionDecision({
      projectRoot: world.root,
      decisionId,
      reviewStatus,
      ...(expectedStatus ? { expectedStatus } : {}),
    });

  it("is refused when somebody reviewed it since, and stored over the review once that was seen", () => {
    review("rejected");
    const { answer, untouched } = leaves(() => review("confirmed", "pending"));
    expect(answer).toMatchObject({ outcome: "version_conflict", decision: { reviewStatus: "rejected" } });
    expect(untouched).toBe(true);
    expect(review("confirmed", "rejected")).toMatchObject({
      outcome: "session_decision_reviewed",
      decision: { reviewStatus: "confirmed" },
    });
  });

  it("is not stopped by another decision's review or by a later Session", () => {
    const other = session(world, "other", 2).decisionIds[0]!;
    world.store.reviewSessionDecision({ projectRoot: world.root, decisionId: other, reviewStatus: "rejected" });
    expect(review("confirmed", "pending")).toMatchObject({ outcome: "session_decision_reviewed", duplicate: false });
  });

  it("is answered as done when its answer was lost", () => {
    review("confirmed", "pending");
    expect(leaves(() => review("confirmed", "pending"))).toMatchObject({
      answer: { outcome: "session_decision_reviewed", duplicate: true },
      untouched: true,
    });
  });

  it("compares nothing for a caller that says nothing of the review", () => {
    review("rejected");
    expect(review("confirmed")).toMatchObject({ outcome: "session_decision_reviewed", duplicate: false });
  });
});

describe("naming a project's repository", () => {
  const FIRST = "https://example.invalid/first";
  const SECOND = "https://example.invalid/second";
  const MINE = "https://example.invalid/mine";
  const name = (repositoryUrl: string | null, expectedRepositoryUrl?: string | null) =>
    world.store.updateProject(world.projectId, {
      repositoryUrl,
      ...(expectedRepositoryUrl === undefined ? {} : { expectedRepositoryUrl }),
    });
  const stored = () => world.store.getProjectById(world.projectId)?.repositoryUrl ?? null;

  it.each([
    { was: null, since: SECOND, asked: MINE },
    { was: FIRST, since: SECOND, asked: MINE },
    { was: FIRST, since: null, asked: MINE },
    { was: FIRST, since: SECOND, asked: null },
  ])("shown $was, changed to $since: asking for $asked is refused, then stored", ({ was, since, asked }) => {
    name(was);
    name(since);
    const { untouched } = leaves(() => expect(() => name(asked, was)).toThrow(/project_repository_url_changed/));
    expect(untouched).toBe(true);
    name(asked, since);
    expect(stored()).toBe(asked);
  });

  it("is not stopped by a change of the project's name or state", () => {
    name(FIRST);
    world.store.updateProject(world.projectId, { name: "Fictional meadow" });
    expect(name(MINE, FIRST)?.repositoryUrl).toBe(MINE);
  });

  it("is answered as done when its answer was lost", () => {
    name(MINE, null);
    expect(name(MINE, null)?.repositoryUrl).toBe(MINE);
  });

  it("compares nothing for a caller that says nothing of the URL, or changes something else", () => {
    name(FIRST);
    expect(name(MINE)?.repositoryUrl).toBe(MINE);
    expect(world.store.updateProject(world.projectId, { status: "paused", expectedRepositoryUrl: null })).toMatchObject(
      { status: "paused", repositoryUrl: MINE },
    );
  });
});
