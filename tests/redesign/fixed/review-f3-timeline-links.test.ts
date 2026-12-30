// Reproduction of review finding F3: a timeline page of one row carried one entry per Session of the range with
// Knowledge (createdBySession) and every link of the page's Sessions.
import { describe, expect, it } from "vitest";
import { copyRows, fixture } from "../../helpers/repro-fixture.js";

function timelineWithLinks(linked: number) {
  const f = fixture();
  const project = f.project("p");
  const hub = f.finalize(project, "hub", { completedAt: "2026-03-20T00:00:00.000Z", files: [] });
  const sessionTemplate = f.db.prepare("SELECT * FROM sessions WHERE id = ?").get(hub) as Record<string, unknown>;
  const addSession = copyRows(f.db, "sessions", sessionTemplate);
  const recorded = f.store.recordKnowledge(
    {
      projectRoot: project.root,
      idempotencyKey: "template",
      kind: "gotcha",
      title: "Template",
      body: "Template body.",
    },
    "agent",
  ) as unknown as { knowledge: { id: string } };
  const knowledgeTemplate = f.db.prepare("SELECT * FROM knowledge WHERE id = ?").get(recorded.knowledge.id) as Record<
    string,
    unknown
  >;
  const addKnowledge = copyRows(f.db, "knowledge", knowledgeTemplate);
  const link = f.db.prepare(
    `INSERT INTO session_links (id, session_id, related_session_id, relation, source, created_at)
     VALUES (?, ?, ?, 'related', 'web', ?)`,
  );
  f.db.exec("BEGIN");
  for (let index = 0; index < linked; index += 1) {
    const id = `o-${String(index).padStart(4, "0")}`;
    const completedAt = new Date(Date.UTC(2026, 2, 1) + index * 60_000).toISOString();
    addSession({ id, idempotency_key: id, completed_at: completedAt, started_at: null });
    const stamp = "2026-03-10T00:00:00.000Z";
    addKnowledge({
      id: `k-${index}`,
      idempotency_key: `k-${index}`,
      session_id: id,
      created_at: stamp,
      updated_at: stamp,
    });
    link.run(`l-${index}`, hub, id, new Date(Date.UTC(2026, 0, 1) + index * 1000).toISOString());
  }
  f.db.exec("COMMIT");
  return f.store.getTimeline({
    projectId: project.id,
    from: "2026-03-01",
    to: "2026-03-21",
    limit: 1,
    timeZone: "UTC",
  });
}

describe("review F3: timeline page size", () => {
  it("review F3: a one-row page does not grow with the hub's links or the range's Knowledge", () => {
    // The numbers under `totals` are written as 0: the range's totals legitimately say 12 or 1,200. Their entries, the
    // links and every other field (numbers included) may not grow.
    const zeroNumbers = (value: unknown): unknown => {
      if (typeof value === "number") return 0;
      if (Array.isArray(value)) return value.map(zeroNumbers);
      if (value && typeof value === "object") {
        return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, zeroNumbers(entry)]));
      }
      return value;
    };
    const size = (result: unknown) =>
      JSON.stringify(result, (key, value: unknown) => (key === "totals" ? zeroNumbers(value) : value)).length;
    const small = size(timelineWithLinks(12));
    const large = size(timelineWithLinks(1_200));
    expect(large).toBe(small);
  });
});
