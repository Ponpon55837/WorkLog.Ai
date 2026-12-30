// #659 mcp-a round 5, M1 (advice-p1-closeout 1.4): two newest Knowledge rows with 100 globs of 4,096 characters each,
// matching nothing, use up a path read's match budget, so the read stops before the older Knowledge that applies to
// the path. Phase 3 (knowledge_applies) reads no stored list on a path read and closes it. Written only against calls
// that exist on the base ref (3028c80a); synthetic data only.
import { describe, expect, it } from "vitest";
import { fixture, type Fixture } from "../../helpers/repro-fixture.js";
import { buildProjectionsIfAny } from "../../helpers/projections-if-any.js";

const globs = (salt: string) =>
  Array.from({ length: 100 }, (_, entry) => `docs/${salt}${entry}/${"a".repeat(4_096)}`.slice(0, 4_090) + "/*.md");

function seeded(): { f: Fixture; root: string; normal: string } {
  const f = fixture();
  buildProjectionsIfAny(f.store);
  const { root } = f.project("m1");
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
    if (recorded.outcome !== "knowledge_recorded") throw new Error(`Could not record ${key}.`);
    return recorded.knowledge.id;
  };
  const normal = record("normal", ["src/a.ts"]);
  f.db.prepare("UPDATE knowledge SET updated_at = ? WHERE id = ?").run("2031-03-01T00:00:00.000Z", normal);
  for (const row of [0, 1]) {
    f.db
      .prepare("UPDATE knowledge SET applies_to_json = ?, updated_at = ? WHERE id = ?")
      .run(
        JSON.stringify(globs(`m1${row}-`)),
        `2031-03-0${2 + row}T00:00:00.000Z`,
        record(`big-${row}`, ["docs/x.md"]),
      );
  }
  return { f, root, normal };
}

const stateOf = (result: unknown) =>
  (result as { completeness?: { state?: string } }).completeness?.state ?? "complete";

describe("#659 M1", () => {
  it("#659 M1: two Knowledge rows of 100 long globs do not hide the Knowledge that applies to the path", () => {
    const { f, root, normal } = seeded();
    const history = f.store.getFileHistory({ projectRoot: root, paths: ["src/a.ts"] }) as unknown as {
      knowledge?: Array<{ id: string }>;
    };
    const context = f.store.getContext(root, { paths: ["src/a.ts"] }) as unknown as {
      relevant?: { knowledge?: Array<{ id: string }> };
    };
    const recall = f.store.recall({ projectRoot: root, paths: ["src/a.ts"], limit: 8 }) as unknown as {
      hits?: Array<{ id: string }>;
    };
    expect({
      fileHistory: [(history.knowledge ?? []).some((item) => item.id === normal), stateOf(history)],
      context: [(context.relevant?.knowledge ?? []).some((item) => item.id === normal), stateOf(context)],
      recall: [(recall.hits ?? []).some((hit) => hit.id === normal), stateOf(recall)],
    }).toEqual({ fileHistory: [true, "complete"], context: [true, "complete"], recall: [true, "complete"] });
  }, 120_000);
});
