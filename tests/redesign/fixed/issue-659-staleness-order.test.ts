// #659 mcp-a round 5, L2 (advice-p1-closeout 1.5): 40 rows of 100 globs of 4,096 characters each (the most an import
// accepts) use up the project's staleness match budget, and the 40 ordinary Knowledge that later Sessions touched are
// left unchecked when they come after them: in the Web list (newest first) when the large rows are newer, in the Agent
// review (oldest first) when they are older. The path projection (knowledge_waiting) reads no
// stored list when a list or a request asks, and closes it. Written only against calls that exist on the base ref (3028c80a); synthetic data only.
import { afterEach, describe, expect, it, vi } from "vitest";
import { fixture } from "../../helpers/repro-fixture.js";
import { buildProjectionsIfAny } from "../../helpers/projections-if-any.js";

const NORMAL = 40;

afterEach(() => {
  vi.useRealTimers();
});

const globs = (salt: string) =>
  Array.from({ length: 100 }, (_, entry) => `docs/${salt}${entry}/${"a".repeat(4_096)}`.slice(0, 4_090) + "/*.md");

function seeded(largeFirst: boolean) {
  const f = fixture();
  const { root } = f.project(largeFirst ? "large-first" : "large-last");
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2031, 2, 1));
  const record = (key: string, appliesTo: string[]) => {
    vi.setSystemTime(Date.now() + 60_000);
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
  const large = () => {
    for (let index = 0; index < 40; index += 1) {
      f.db
        .prepare("UPDATE knowledge SET applies_to_json = ? WHERE id = ?")
        .run(JSON.stringify(globs(`b${index}-`)), record(`large-${index}`, ["docs/x.md"]));
    }
  };
  if (largeFirst) large();
  const normals = Array.from({ length: NORMAL }, (_, index) => record(`normal-${index}`, [`src/m${index}/*.ts`]));
  if (!largeFirst) large();
  for (let session = 0; session < 10; session += 1) {
    vi.setSystemTime(Date.now() + 60_000);
    f.store.finalizeSession({
      projectRoot: root,
      idempotencyKey: `session-${session}`,
      title: `Synthetic change ${session}`,
      summary: "Synthetic.",
      changedFiles: Array.from({ length: 4 }, (_, file) => `src/m${(session * 4 + file) % NORMAL}/f${file}.ts`),
    });
  }
  buildProjectionsIfAny(f.store);
  return { f, root, normals };
}

describe("#659 L2", () => {
  it("#659 L2: 40 large appliesTo rows leave none of 40 ordinary Knowledge unchecked, in the Web list or the Agent review", () => {
    const later = seeded(false);
    const listed = later.f.store.searchKnowledge({ projectRoot: later.root, limit: 100 }) as unknown as {
      items: Array<{ id: string; possiblyStale?: unknown }>;
    };
    const webStale = listed.items.filter((item) => later.normals.includes(item.id) && item.possiblyStale).length;

    const earlier = seeded(true);
    const review = earlier.f.store.requestAgentReview({
      projectRoot: earlier.root,
      idempotencyKey: "l2",
    }) as unknown as {
      request?: { id: string };
    };
    const reviewed = review.request
      ? (
          earlier.f.db
            .prepare("SELECT item_id FROM agent_review_request_items WHERE request_id = ? AND item_kind = 'knowledge'")
            .all(review.request.id) as Array<{ item_id: string }>
        ).filter((row) => earlier.normals.includes(row.item_id)).length
      : 0;

    expect({ webStale, reviewed }).toEqual({ webStale: NORMAL, reviewed: NORMAL });
  }, 120_000);
});
