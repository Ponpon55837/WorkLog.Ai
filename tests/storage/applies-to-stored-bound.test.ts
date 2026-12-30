/*
 * What a write stores in appliesTo is what an import accepts (#659 V2): an entry within the write limit that masking
 * takes past MAX_STORED_APPLIES_TO_ENTRY_LENGTH is stored as its first marker alone.
 */
import { describe, expect, it } from "vitest";
import { MAX_APPLIES_TO_ENTRY_LENGTH, MAX_STORED_APPLIES_TO_ENTRY_LENGTH } from "../../packages/core/src/index.js";
import { redactText } from "../../packages/storage/src/secret-redaction.js";
import type { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { fixture } from "../helpers/repro-fixture.js";
import { randomFrom } from "../helpers/random-text.js";

const LONG = 'cookie:="'.repeat(111);
const ATOMS = ['cookie:="', "token=", "password: ", "src/", "a", "**/", ".ts", " ", '"', "x9Kd02mLqP".repeat(3)];

function openWith(name: string) {
  const f = fixture();
  const { root, id } = f.project(name);
  const record = (key: string, appliesTo: string[]) => {
    const recorded = f.store.recordKnowledge(
      {
        projectRoot: root,
        idempotencyKey: key,
        kind: "gotcha",
        title: `Synthetic rule ${key}`,
        body: "Synthetic.",
        appliesTo,
      },
      "agent",
    );
    if (recorded.outcome !== "knowledge_recorded") throw new Error(`${key} was ${recorded.outcome}.`);
    return recorded;
  };
  return { ...f, root, id, record };
}

const returns = (store: WorkIntelligenceStore, projectId: string) => {
  const bundle = store.exportProjectData({ projectIds: [projectId] });
  const target = fixture();
  target.store.importProjectData({ bundle });
  expect(target.store.exportProjectData({ projectIds: [projectId] }).tables.knowledge).toEqual(bundle.tables.knowledge);
};

describe("appliesTo within the bound an import accepts", () => {
  it("a record, its repeat, an edit and a candidate store the marker and leave the entry beside it", () => {
    const f = openWith("bound");
    const first = f.record("one", [LONG, "src/a.ts"]);
    expect(first.knowledge.appliesTo).toEqual([expect.stringMatching(/^\[REDACTED:[a-z_]+\]$/), "src/a.ts"]);
    expect(f.record("one", [LONG, "src/a.ts"])).toMatchObject({ duplicate: true });

    const second = f.record("two", ["src/b.ts"]).knowledge.id;
    const updated = f.store.updateKnowledge({ projectRoot: f.root, knowledgeId: second, appliesTo: [LONG] }, "agent");
    expect(updated).toMatchObject({ knowledge: { appliesTo: [first.knowledge.appliesTo[0]] } });

    const session = f.finalize(f, "source", { completedAt: "2031-01-02T00:00:00.000Z", files: ["src/a.ts"] });
    const asked = f.store.requestKnowledgeCandidates(f.root);
    if (asked.outcome !== "knowledge_candidate_request") throw new Error("Expected a candidate request.");
    const submitted = f.store.submitKnowledgeCandidates({
      requestId: asked.request.id,
      candidates: [
        {
          sourceSessionId: session,
          kind: "gotcha",
          title: "Synthetic candidate",
          body: "Synthetic.",
          appliesTo: [LONG],
          rationale: "Synthetic.",
        },
      ],
    });
    expect(submitted).toMatchObject({ candidates: [{ appliesTo: [first.knowledge.appliesTo[0]] }] });
    returns(f.store, f.id);
  });

  it("a record stored by an older version keeps its long entry when another field is edited, and answers its repeat", () => {
    const f = openWith("older");
    const { id } = f.record("old", [LONG]).knowledge;
    const old = redactText(LONG).value;
    expect(old.length).toBeGreaterThan(MAX_STORED_APPLIES_TO_ENTRY_LENGTH);
    f.db.prepare("UPDATE knowledge SET applies_to_json = ? WHERE id = ?").run(JSON.stringify([old]), id);
    f.db
      .prepare(
        "UPDATE knowledge_audit SET after_json = json_set(after_json, '$.appliesTo[0]', ?) WHERE knowledge_id = ?",
      )
      .run(old, id);
    expect(f.record("old", [LONG])).toMatchObject({ duplicate: true });
    const edited = f.store.updateKnowledge({ projectRoot: f.root, knowledgeId: id, title: "Another title" }, "agent");
    expect(edited).toMatchObject({ outcome: "knowledge_updated" });
  });

  it("random entries within the write limit are stored within the import bound and return from an export", () => {
    const f = openWith("random");
    const random = randomFrom(659);
    let marked = 0;
    for (let index = 0; index < 300; index += 1) {
      const pure = 8 + random(3);
      const atom = ATOMS[random(ATOMS.length)]!;
      const entry = Array.from({ length: MAX_APPLIES_TO_ENTRY_LENGTH }, () =>
        random(10) < pure ? atom : ATOMS[random(ATOMS.length)]!,
      )
        .join("")
        .slice(0, random(2) === 0 ? MAX_APPLIES_TO_ENTRY_LENGTH - 1 : 1 + random(MAX_APPLIES_TO_ENTRY_LENGTH));
      const { knowledge } = f.record(`r${index}`, [entry]);
      for (const stored of knowledge.appliesTo) {
        expect(stored.length).toBeLessThanOrEqual(MAX_STORED_APPLIES_TO_ENTRY_LENGTH);
        if (/^\[REDACTED:[a-z_]+\]$/.test(stored)) marked += 1;
      }
    }
    expect(marked).toBeGreaterThan(0);
    returns(f.store, f.id);
  });
});
