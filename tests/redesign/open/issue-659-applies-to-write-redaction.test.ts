// #659 mcp-a round 6 (invariants advice V2): a write checks appliesTo (30 entries of 1,000 characters) before it
// redacts, so a 999-character entry shaped like credentials is stored as 4,107 characters, past the 4,096 the import
// takes, and the project's own export is refused. Target: what a write stores imports again (or the write is refused).
// Must be closed before 1.8.0; the fix waits for #675's `fit` (a write replaces an entry that redaction lengthens past
// 4,096 characters with its first marker). Written only against calls that exist on the base ref (3028c80a); synthetic data only.
import { describe, expect, it } from "vitest";
import { fixture } from "../../helpers/repro-fixture.js";

describe("#659 V2", () => {
  it("#659 V2: a 999-character credential-like appliesTo a write stores exports and imports again", () => {
    const f = fixture();
    const { root, id } = f.project("v2");
    const recorded = f.store.recordKnowledge({
      projectRoot: root,
      idempotencyKey: "v2",
      kind: "gotcha",
      title: "Synthetic rule",
      body: "Synthetic.",
      appliesTo: ['cookie:="'.repeat(111)],
    });
    if (recorded.outcome !== "knowledge_recorded") return;
    const bundle = f.store.exportProjectData({ type: "project", projectId: id });
    const destination = fixture();
    expect(() => destination.store.importProjectData({ bundle })).not.toThrow();
  });
});
