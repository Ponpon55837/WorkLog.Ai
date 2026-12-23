/*
 * What a finalize is to the record under its idempotencyKey is told by one print of the whole request:
 *
 *   print(q') = print(q)  <=>  q' and q send the same content (the text masked as the write stores it)
 *
 * The two keys that address the record are no content, and neither is what the server supplies (clock, context).
 */
import type { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import type { FinalizeSessionInput } from "../../packages/core/src/index.js";
import { finalizeSessionInputSchema } from "../../packages/schema/src/index.js";
import { at, fixture } from "../helpers/repro-fixture.js";

const HIDDEN = "<private>Fictional hidden words</private>";
const SUMMARY = `Fictional work ${HIDDEN} done.`;
const diagram = (label: string) => ({
  kind: "architecture" as const,
  formatVersion: 1 as const,
  title: "Fictional flow",
  source: JSON.stringify({ version: 1, nodes: [{ id: "shed", label }], edges: [] }),
});

/** A done request that sends every part a nested variant changes, and no completion time. */
function request(root: string): FinalizeSessionInput {
  return {
    projectRoot: root,
    idempotencyKey: "key",
    title: "Fictional title",
    summary: SUMMARY,
    workSummary: {
      outcomes: ["Fictional outcome"],
      scope: [],
      decisions: [{ text: "Fictional decision", origin: "agent_autonomous" }],
      verification: [],
      nextSteps: [],
    },
    verification: { status: "passed", gaps: ["Fictional browser not run"] },
    git: { branch: "main", dirty: false },
    changedFiles: ["src/a.ts"],
    changedFilesProvenance: [{ path: "src/a.ts", sources: ["agent"], references: ["Fictional one"] }],
  } as FinalizeSessionInput;
}

type Variant = (base: FinalizeSessionInput) => Partial<FinalizeSessionInput>;

/** One variant for each key of the request: it changes that key alone. */
const VARIANTS: Record<keyof typeof finalizeSessionInputSchema.shape, Variant> = {
  projectRoot: (base) => ({ projectRoot: `${base.projectRoot}/` }),
  idempotencyKey: () => ({ idempotencyKey: "another-key" }),
  title: () => ({ title: "Another title" }),
  summary: () => ({ summary: "Another summary." }),
  workSummary: (base) => ({ workSummary: { ...base.workSummary!, outcomes: ["Another outcome"] } }),
  privateSelection: () => ({
    privateSelection: {
      baseVersion: "any",
      blocks: [{ field: "summary", start: SUMMARY.indexOf(HIDDEN), end: SUMMARY.indexOf(HIDDEN) + HIDDEN.length }],
    },
  }),
  externalSessionId: () => ({ externalSessionId: "external" }),
  agentModel: () => ({ agentModel: "fiction-model" }),
  handoffPath: () => ({ handoffPath: "closing.md" }),
  handoffContent: () => ({ handoffContent: "Fictional handoff" }),
  events: () => ({ events: [{ type: "note" as const, summary: "Fictional note" }] }),
  changedFiles: () => ({ changedFiles: ["src/b.ts"] }),
  baselineChangedFiles: () => ({ baselineChangedFiles: ["src/c.ts"] }),
  baselineReEditedFiles: () => ({ baselineReEditedFiles: ["src/c.ts"] }),
  changedFilesProvenance: () => ({ changedFilesProvenance: [{ path: "src/a.ts", sources: ["agent"] }] }),
  changedFileChanges: () => ({ changedFileChanges: [{ path: "src/a.ts", status: "modified" }] }),
  verification: () => ({ verification: { status: "failed" } }),
  git: () => ({ git: { branch: "other" } }),
  startedAt: () => ({ startedAt: at(1) }),
  completedAt: () => ({ completedAt: at(2) }),
  parentSessionId: () => ({ parentSessionId: "parent" }),
  relatedSessionIds: () => ({ relatedSessionIds: ["related"] }),
  appliedKnowledgeIds: () => ({ appliedKnowledgeIds: ["knowledge"] }),
  contradictedKnowledgeIds: () => ({ contradictedKnowledgeIds: ["knowledge"] }),
  diagrams: () => ({ diagrams: [diagram("Fictional shed")] }),
  maintainedKnowledgePages: () => ({ maintainedKnowledgePages: ["architecture"] }),
  resolvedOutstandingItemIds: () => ({ resolvedOutstandingItemIds: ["item"] }),
  supersededOutstandingItemIds: () => ({ supersededOutstandingItemIds: ["item"] }),
};

/** A change inside one value, which the value's key alone would not show. */
const NESTED: ReadonlyArray<[string, Variant]> = [
  [
    "workSummary.decisions[].origin",
    (base) => ({
      workSummary: { ...base.workSummary!, decisions: [{ text: "Fictional decision", origin: "user_requested" }] },
    }),
  ],
  ["verification.gaps", () => ({ verification: { status: "passed", gaps: ["Fictional phone not run"] } })],
  ["git.dirty", () => ({ git: { branch: "main", dirty: true } })],
  [
    "changedFilesProvenance[].references",
    () => ({
      changedFilesProvenance: [{ path: "src/a.ts", sources: ["agent"], references: ["Fictional two"] }],
    }),
  ],
];

const ADDRESSING = new Set(["projectRoot", "idempotencyKey"]);

const dataRevision = (db: DatabaseSync) =>
  Number((db.prepare("SELECT data_revision AS r FROM change_revisions").get() as { r: number }).r);

function recorded(change: Partial<FinalizeSessionInput> = {}) {
  const f = fixture();
  const owner = f.project("a");
  const base = { ...request(owner.root), ...change } as FinalizeSessionInput;
  const made = f.store.finalizeSession(base);
  if (made.outcome !== "finalized") throw new Error(made.outcome);
  return { ...f, owner, base, id: made.session.id };
}

const printOf = (f: ReturnType<typeof recorded>, input: FinalizeSessionInput) => {
  const observed = f.store.observeFinalize(input);
  if ("answer" in observed) throw new Error(observed.answer.outcome);
  return observed.fingerprint;
};

describe("the print of a finalize request", () => {
  it("has a variant for every key of the request", () => {
    expect(Object.keys(VARIANTS).sort()).toEqual(Object.keys(finalizeSessionInputSchema.shape).sort());
  });

  it.each([...Object.entries(VARIANTS), ...NESTED])("is told apart by %s exactly when it is content", (name, vary) => {
    const f = recorded();
    const changed = { ...f.base, ...vary(f.base) } as FinalizeSessionInput;
    if (ADDRESSING.has(name)) {
      expect(printOf(f, changed)).toBe(printOf(f, f.base));
      return;
    }
    expect(printOf(f, changed)).not.toBe(printOf(f, f.base));
    const before = dataRevision(f.db);
    expect(f.store.finalizeSession(changed)).toMatchObject({ outcome: "idempotency_conflict", sessionId: f.id });
    expect(dataRevision(f.db)).toBe(before);
  });
});

describe("a finalize sent again", () => {
  // A rewrite sends the summary whole, so this one holds no tag: a tag kept as text would need a named revision.
  const started = { verification: { status: "in_progress" as const }, summary: "Fictional work starts." };

  it("replays a request that sends no completion time, and writes nothing", () => {
    const f = recorded();
    const before = dataRevision(f.db);

    expect(f.store.finalizeSession(f.base)).toMatchObject({ outcome: "finalized", duplicate: true });
    expect(dataRevision(f.db)).toBe(before);
  });

  it("replays a start record sent again, and rewrites it for another one with the same summary", () => {
    const f = recorded(started);
    expect(f.store.finalizeSession(f.base)).toMatchObject({ duplicate: true });

    const changed = { ...f.base, title: "Another title" };
    expect(f.store.finalizeSession(changed)).toMatchObject({ outcome: "finalized", duplicate: false });
    expect(f.store.getSessionById(f.id)!.title).toBe("Another title");
  });

  it("answers a completion sent again to a record set back to in progress, and leaves it there", () => {
    const f = recorded();
    f.store.updateSessionVerification(f.id, { status: "in_progress" });

    expect(f.store.finalizeSession(f.base)).toMatchObject({ outcome: "finalized", duplicate: true });
    expect(f.store.getSessionById(f.id)!.verification!.status).toBe("in_progress");
  });

  it("names the summary tool only when the summary is what differs", () => {
    const f = recorded();

    expect(f.store.finalizeSession({ ...f.base, title: "Another title" })).not.toHaveProperty("suggestedTool");
    expect(f.store.finalizeSession({ ...f.base, summary: "Another summary." })).toMatchObject({
      suggestedTool: "work_update_session_summary",
    });
  });

  it("is refused as unconfirmed when the completed record holds no print", () => {
    const f = recorded();
    f.db.prepare("UPDATE sessions SET request_fingerprint = NULL WHERE id = ?").run(f.id);
    const before = dataRevision(f.db);
    const unconfirmed = { outcome: "idempotency_conflict", cause: "unconfirmed", sessionId: f.id };

    for (const same of [f.base, { ...f.base, title: "Another title" }]) {
      const answer = f.store.finalizeSession(same);
      expect(answer).toMatchObject(unconfirmed);
      expect(answer).not.toHaveProperty("suggestedTool");
    }
    expect(f.store.finalizeSession({ ...f.base, summary: "Another summary." })).toMatchObject({
      ...unconfirmed,
      suggestedTool: "work_update_session_summary",
    });
    expect(dataRevision(f.db)).toBe(before);
  });

  it("rewrites a start record written before prints once, and replays from then on", () => {
    const f = recorded(started);
    f.db.prepare("UPDATE sessions SET request_fingerprint = NULL WHERE id = ?").run(f.id);

    expect(f.store.finalizeSession(f.base)).toMatchObject({ duplicate: false });
    expect(f.store.finalizeSession(f.base)).toMatchObject({ duplicate: true });
  });
});

describe("a record that changes between the observation and the write", () => {
  it("is judged by the row the write reads, with the print the observation made", () => {
    const f = recorded({ verification: { status: "in_progress" }, summary: "Fictional work starts." });
    const done = { ...f.base, verification: { status: "passed" as const } };
    const observed = f.store.observeFinalize(done);
    expect(f.store.finalizeSession(done)).toMatchObject({ duplicate: false });
    const before = dataRevision(f.db);

    expect(f.store.finalizeSession(done, {}, observed)).toMatchObject({ outcome: "finalized", duplicate: true });
    expect(dataRevision(f.db)).toBe(before);
  });

  it("asks to be sent again when the record it was told to replay is gone", () => {
    const f = recorded();
    const observed = f.store.observeFinalize(f.base);
    f.db.prepare("UPDATE sessions SET idempotency_key = 'moved' WHERE id = ?").run(f.id);

    expect(() => f.store.finalizeSession(f.base, {}, observed)).toThrow(/send it again/);
  });
});
