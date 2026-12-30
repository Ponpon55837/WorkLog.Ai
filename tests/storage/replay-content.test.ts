// A write sent again under its key is a replay only when it asks to keep the same content; a read sends no request back.
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";

const stores: WorkIntelligenceStore[] = [];
const tempDirs: string[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true });
});

const TOKEN_A = `ghp_${"a1".repeat(20)}`;
const TOKEN_B = `ghp_${"b2".repeat(20)}`;

function world() {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "wi-replay-")));
  tempDirs.push(root);
  const store = new WorkIntelligenceStore(join(root, "store.sqlite"));
  stores.push(store);
  const project = store.addProject("Replay", root);
  store.updateProject(project.id, { status: "tracked" });
  const finalized = store.finalizeSession({
    projectRoot: root,
    idempotencyKey: "replay",
    title: "Replay",
    summary: "Synthetic.",
  });
  if (finalized.outcome !== "finalized") throw new Error(`Expected finalize: ${finalized.outcome}`);
  const db = (store as unknown as { db: DatabaseSync }).db;
  const stored = () =>
    JSON.stringify(
      ["knowledge", "knowledge_audit", "evidence", "sessions", "projects"].map((table) =>
        db.prepare(`SELECT * FROM ${table} ORDER BY id`).all(),
      ),
    );
  return { root, store, db, stored, sessionId: finalized.session.id };
}

type World = ReturnType<typeof world>;

const knowledge = ({ root, sessionId }: World) => ({
  projectRoot: root,
  idempotencyKey: "rule",
  sessionId,
  kind: "decision" as const,
  title: "Port",
  body: `Use port 1 with ${TOKEN_A}`,
  tags: ["net"],
  references: ["docs/net.md"],
  appliesTo: ["src/net/**"],
});

const outcomeOf = (result: { outcome: string; duplicate?: boolean }) => [result.outcome, result.duplicate];
const REPLAY = ["knowledge_recorded", true];
const CONFLICT = ["idempotency_conflict", undefined];

describe("work_record_knowledge sent again under its key", () => {
  it("refuses other content in any field and writes nothing", () => {
    const env = world();
    const first = knowledge(env);
    env.store.recordKnowledge(first, "agent");
    const before = env.stored();
    for (const change of [
      { title: "Region" },
      { body: "Deploy only to region B" },
      { kind: "gotcha" as const },
      { tags: ["other"] },
      { references: [] },
      { appliesTo: ["src/**"] },
      { sessionId: undefined },
    ]) {
      expect(outcomeOf(env.store.recordKnowledge({ ...first, ...change }, "agent")), JSON.stringify(change)).toEqual(
        CONFLICT,
      );
    }
    expect(env.stored()).toBe(before);
  });

  it("replays what differs only in spacing, separators or a masked value", () => {
    const env = world();
    const first = knowledge(env);
    env.store.recordKnowledge(first, "agent");
    const again = {
      ...first,
      title: "  Port ",
      body: `Use port 1 with ${TOKEN_B}\n`,
      tags: ["net", " net "],
      appliesTo: ["src\\net\\**"],
    };
    expect(outcomeOf(env.store.recordKnowledge(again, "agent"))).toEqual(REPLAY);
  });

  it("replays the original request after the Knowledge was edited", () => {
    const env = world();
    const first = knowledge(env);
    const recorded = env.store.recordKnowledge(first, "agent");
    if (recorded.outcome !== "knowledge_recorded") throw new Error("Expected Knowledge");
    env.store.updateKnowledge(
      { projectRoot: env.root, knowledgeId: recorded.knowledge.id, title: "Port (edited)" },
      "agent",
    );
    expect(outcomeOf(env.store.recordKnowledge(first, "agent"))).toEqual(REPLAY);
  });

  it("counts a supersedesId that names Knowledge as content, and one that names nothing as none", () => {
    const env = world();
    const old = env.store.recordKnowledge({ ...knowledge(env), idempotencyKey: "old", title: "Old" }, "agent");
    if (old.outcome !== "knowledge_recorded") throw new Error("Expected Knowledge");
    const first = knowledge(env);
    env.store.recordKnowledge(first, "agent");
    const before = env.stored();
    expect(outcomeOf(env.store.recordKnowledge({ ...first, supersedesId: old.knowledge.id }, "agent"))).toEqual(
      CONFLICT,
    );
    expect(env.stored()).toBe(before);

    const unknown = { ...first, idempotencyKey: "unknown", supersedesId: "no-such-knowledge" };
    env.store.recordKnowledge(unknown, "agent");
    expect(outcomeOf(env.store.recordKnowledge(unknown, "agent"))).toEqual(REPLAY);

    const superseding = { ...first, idempotencyKey: "superseding", supersedesId: old.knowledge.id };
    env.store.recordKnowledge(superseding, "agent");
    expect(outcomeOf(env.store.recordKnowledge(superseding, "agent"))).toEqual(REPLAY);
    expect(outcomeOf(env.store.recordKnowledge({ ...superseding, supersedesId: undefined }, "agent"))).toEqual(
      CONFLICT,
    );
  });

  it("replays a key whose creation record is gone: there is nothing to compare", () => {
    const env = world();
    const first = knowledge(env);
    env.store.recordKnowledge(first, "agent");
    env.db.prepare("DELETE FROM knowledge_audit").run();
    expect(outcomeOf(env.store.recordKnowledge({ ...first, title: "Region" }, "agent"))).toEqual(REPLAY);
  });
});

describe("work_attach_evidence sent again for the same reference", () => {
  const evidence = ({ sessionId }: World) => ({
    sessionId,
    kind: "test",
    reference: "pnpm test",
    summary: "12 passed",
  });

  it("refuses another summary, or none, and writes nothing", () => {
    const env = world();
    env.store.attachEvidence(evidence(env));
    const before = env.stored();
    for (const summary of ["3 FAILED", undefined]) {
      expect(env.store.attachEvidence({ ...evidence(env), summary })).toEqual({
        outcome: "idempotency_conflict",
        reason: "這筆紀錄已有相同 reference 的證據，內容不同；若是新的觀察請用不同的 reference。",
      });
    }
    expect(env.stored()).toBe(before);
    expect(outcomeOf(env.store.attachEvidence({ ...evidence(env), summary: " 12 passed " }))).toEqual([
      "evidence_attached",
      true,
    ]);
  });

  it("replays a summary holding half a character pair, as the database keeps it", () => {
    const env = world();
    const request = { ...evidence(env), summary: "x\uD800y" };
    env.store.attachEvidence(request);
    const before = env.stored();
    expect(outcomeOf(env.store.attachEvidence(request))).toEqual(["evidence_attached", true]);
    expect(env.stored()).toBe(before);
  });

  it("says that the reference is voided, whatever the summary says, and writes nothing", () => {
    const env = world();
    const attached = env.store.attachEvidence(evidence(env));
    if (attached.outcome !== "evidence_attached") throw new Error("Expected evidence");
    env.store.setEvidenceVoid({ evidenceId: attached.evidence.id, voided: true, reason: "Fixture." });
    const before = env.stored();
    for (const summary of ["3 FAILED", "12 passed", undefined]) {
      expect(env.store.attachEvidence({ ...evidence(env), summary })).toMatchObject({
        outcome: "evidence_voided",
        evidence: { id: attached.evidence.id, summary: "12 passed", voided: { reason: "Fixture." } },
      });
    }
    expect(env.stored()).toBe(before);
  });
});

describe("work_get_context", () => {
  it("does not send the request's own task and paths back", () => {
    const { root, store } = world();
    const context = store.getContext(root, { task: "Replay", paths: ["src/a.ts"] });
    if (context.outcome !== "context") throw new Error(context.outcome);
    expect(Object.keys(context.relevant!)).not.toContain("task");
    expect(Object.keys(context.relevant!)).not.toContain("paths");
  });
});
