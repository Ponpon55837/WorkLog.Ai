// The six silent losses and the one question without an end that the random run of the backbone's model stopped at,
// played by the product.
import { afterAll, describe, expect, it } from "vitest";
import { firstVersion } from "../../../packages/storage/src/first-versions.js";
import { reviewAsEarlier } from "../../helpers/earlier-review.js";
import { alike, answerFile, later, listed, oldFile, redact, upgrade } from "./seven.js";
import { bring, cleanup, conflicts, DIAGRAM, fileOf, row, type Pc } from "./world.js";

afterAll(cleanup);

type Three = [Pc, Pc, Pc];
const isVoided = (pc: Pc) => row(pc, "evidence").voided_at !== null;
function setVoid(pc: Pc, voided: boolean): void {
  later();
  pc.store.setEvidenceVoid({ evidenceId: String(row(pc, "evidence").id), voided, reason: "Synthetic." });
  later();
}
const knowledge = (pc: Pc, key: string) => row(pc, "knowledge", `idempotency_key = '${key}'`);
const decision = (pc: Pc) => row(pc, "session_decisions");
function review(pc: Pc, input: { reviewStatus: string; knowledgeId?: string }): string {
  later();
  const done = reviewAsEarlier(pc, {
    decisionId: String(decision(pc).id),
    projectRoot: pc.root,
    ...input,
  } as never) as { outcome: string };
  later();
  return done.outcome;
}
const point = (pc: Pc, key: string) =>
  review(pc, { reviewStatus: "promoted", knowledgeId: String(knowledge(pc, key).id) });
const pointsAt = (pc: Pc) =>
  ["n1", "n2"].find((key) => knowledge(pc, key).id === decision(pc).knowledge_id) ?? "nothing";
function withTargets(pc: Pc): void {
  for (const idempotencyKey of ["n1", "n2"])
    pc.store.recordKnowledge(
      {
        projectRoot: pc.root,
        idempotencyKey,
        kind: "gotcha",
        title: idempotencyKey,
        body: "Synthetic.",
        sessionId: String(decision(pc).session_id),
      },
      "agent",
    );
}

describe("what a computer of 1.7 changed after another one took its earlier text", () => {
  /** A of 1.7 and B void the same Evidence and agree; A takes that back; C has the row as it was. */
  function takenBack(): Three {
    const [a, b, c] = alike("ABC", () => {}) as Three;
    setVoid(a, true);
    setVoid(b, true);
    expect(listed(bring(b, oldFile(a)))).toEqual([]);
    setVoid(a, false);
    expect(listed(bring(c, oldFile(a)))).toEqual([]);
    expect([a, b, c].map(isVoided)).toEqual([false, true, false]);
    return [a, b, c];
  }
  it("is asked about where the two meet", () => {
    const [a, b] = takenBack();
    expect(conflicts(bring(b, oldFile(a)))).toEqual(["evidence:order_unknown"]);
  });
  it("H: is asked about, or stays, on the third computer", () => {
    const [, b, c] = takenBack();
    const told = listed(bring(c, fileOf(b)));
    expect(told.length > 0 || !isVoided(c)).toBe(true);
  });
  it("H: is asked about, or stays, on the computer it was made on", () => {
    const [a, b, c] = takenBack();
    const told = listed(bring(c, fileOf(b)));
    const upgraded = upgrade(a);
    told.push(...listed(bring(upgraded, fileOf(c))));
    expect(told.length > 0 || !isVoided(upgraded)).toBe(true);
  });

  it("H: seed 23722, the Knowledge a decision was turned into", () => {
    const [a, b, c] = alike("ABC", withTargets) as Three;
    point(a, "n1");
    point(c, "n2");
    expect(listed(bring(b, fileOf(c)))).toEqual([]);
    const file = oldFile(a);
    expect(listed(bring(b, file))).toEqual(["session_decisions:order_unknown"]);
    const theirs = file.tables.session_decisions[0]!;
    theirs.vv = firstVersion("session_decisions", theirs as never);
    answerFile(b, file, "session_decisions", String(decision(b).id));
    point(a, "n2");
    expect(listed(bring(c, oldFile(a)))).toEqual([]);
    expect([a, b, c].map(pointsAt)).toEqual(["n2", "n1", "n2"]);
    const told = listed(bring(c, fileOf(b)));
    expect(told.length > 0 || pointsAt(c) === "n2").toBe(true);
  });
});

describe("the histories of which nothing is lost", () => {
  it.each([17825, 2790])("seed %i: a copy nobody changed is replaced by a change made knowing it", (seed) => {
    const [a, before, c] = alike("ABC", () => {}) as Three;
    setVoid(before, true);
    const b = upgrade(before);
    setVoid(b, false);
    expect(listed(bring(a, fileOf(b), seed === 17825 ? "merge" : "newer-wins"))).toEqual([]);
    setVoid(b, true);
    expect(listed(bring(a, fileOf(b)))).toEqual([]);
    expect(listed(seed === 17825 ? bring(a, fileOf(c)) : bring(c, fileOf(a)))).toEqual([]);
    expect([a, seed === 17825 ? a : c].map(isVoided)).toEqual([true, true]);
  });

  it("seed 19191: archived on both, activated again on one, and still replaced by the newer one", () => {
    const [a, b, c] = alike("ABC", () => {}) as Three;
    const old = String(knowledge(b, "k").id);
    const setStatus = (status: "archived" | "active") => {
      later();
      b.store.updateKnowledge({ projectRoot: b.root, knowledgeId: old, status }, "agent");
      later();
    };
    setStatus("archived");
    a.store.recordKnowledge(
      {
        projectRoot: a.root,
        idempotencyKey: "next",
        kind: "gotcha",
        title: "Next",
        body: "Synthetic.",
        supersedesId: old,
      },
      "agent",
    );
    expect(listed(bring(c, fileOf(b)))).toEqual([]);
    expect(listed(bring(c, oldFile(a), "merge"))).toEqual([]);
    setStatus("active");
    expect(listed(bring(c, fileOf(b)))).toEqual([]);
    expect(listed(bring(c, oldFile(a), "merge"))).toEqual([]);
    expect([knowledge(c, "k").status, knowledge(c, "next").status]).toEqual(["archived", "active"]);
  });

  it("seed 13681: a decision of a person has no review to take back", () => {
    const [a, , c] = alike("ABC", withTargets) as Three;
    const before = oldFile(a);
    const save = (decisions: unknown[], idempotencyKey: string) =>
      c.store.updateSessionWorkSummary(
        {
          sessionId: String(decision(c).session_id),
          idempotencyKey,
          mode: "replace",
          workSummary: { outcomes: ["O"], scope: ["src"], decisions, verification: ["V"], nextSteps: [] },
        } as never,
        "web",
      );
    expect(point(c, "n2")).toBe("session_decision_reviewed");
    save([{ text: "Keep it dry.", origin: "user_requested" }], "one");
    save([], "two");
    expect(review(c, { reviewStatus: "pending" })).toBe("not_found");
    const kept = decision(c);
    expect(listed(bring(c, before))).toEqual([]);
    expect(decision(c)).toEqual(kept);
  });

  it("seed 15536: what was masked at 1.7 is asked about, or masked in the file too", () => {
    const source = (pc: Pc) => String(row(pc, "session_diagrams").source);
    const secret = `ghp_${"D".repeat(36)}`;
    const [, known, c] = alike("ABC", (pc) => {
      pc.db.prepare("UPDATE session_diagrams SET source = ?").run(DIAGRAM(secret));
    }) as Three;
    const b = upgrade(redact(known));
    const masked = source(b);
    bring(b, fileOf(b));
    expect(listed(bring(b, fileOf(c)))).toEqual([]);
    expect([masked.includes(secret), source(b)]).toEqual([false, masked]);

    // Words that only the person of B hid: no rule finds them in the file.
    const [, own, d] = alike("ABC", () => {}) as Three;
    own.db.prepare("UPDATE session_diagrams SET source = ?").run(DIAGRAM("[REDACTED]"));
    const e = upgrade(own);
    bring(e, fileOf(e));
    expect(listed(bring(e, fileOf(d)))).toEqual(["sessions:order_unknown"]);
    expect(source(e)).toBe(DIAGRAM("[REDACTED]"));
  });
});
