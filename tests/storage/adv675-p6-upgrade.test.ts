// adv-675 part 6: update-log rows from before prints keep their replay where the old rule confirms the request, and
// keep their key taken where it cannot. ADV675_BASE_DB names a database the base wrote; without it
// the rows are put into the form of before by SQL.
import { copyFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it } from "vitest";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { fixture } from "../helpers/repro-fixture.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

type Any = Record<string, any>;
const opened: Array<() => void> = [];
afterEach(() => {
  for (const close of opened.splice(0)) close();
});

function legacyStore(): { store: WorkIntelligenceStore; db: DatabaseSync; sessionId: string } {
  const base = process.env.ADV675_BASE_DB;
  if (base) {
    const directory = makeTemporaryDirectory("adv675-upgrade-");
    copyFileSync(base, join(directory, "work-intelligence.db"));
    const store = new WorkIntelligenceStore(join(directory, "work-intelligence.db"));
    opened.push(() => {
      store.close();
      rmSync(directory, { recursive: true, force: true });
    });
    const db = (store as unknown as { db: DatabaseSync }).db;
    return { store, db, sessionId: (db.prepare("SELECT id FROM sessions").get() as Any).id };
  }
  const f = fixture();
  const owner = f.project("legacy");
  const sessionId = f.finalize(owner, "legacy", { completedAt: "2031-03-01T00:00:00.000Z", files: ["src/a.ts"] });
  f.store.updateSessionSummary({
    sessionId,
    idempotencyKey: "leg-s",
    mode: "append",
    summary: "Legacy appended note.",
  });
  f.store.updateSessionSummary({
    sessionId,
    idempotencyKey: "leg-b",
    mode: "append",
    summary: "B <private>x</private>",
  });
  f.store.updateSessionSummary({ sessionId, idempotencyKey: "leg-r", mode: "replace", summary: "Legacy replaced." });
  f.store.updateSessionWorkSummary(
    {
      sessionId,
      idempotencyKey: "leg-w",
      mode: "patch",
      workSummary: { outcomes: ["Legacy outcome"] },
    } as never,
    "web",
  );
  const cell = f.db.prepare("UPDATE session_summary_updates SET summary = ? WHERE idempotency_key = ?");
  cell.run("Legacy appended note.", "leg-s");
  cell.run("B [REDACTED:private_block]", "leg-b");
  cell.run("Legacy replaced.", "leg-r");
  f.db
    .prepare("UPDATE session_work_summary_updates SET work_summary_json = ? WHERE idempotency_key = 'leg-w'")
    .run('{"outcomes":["Legacy outcome"]}');
  return { store: f.store, db: f.db, sessionId };
}

it("after the upgrade: the requests of before replay, anything else under their keys is an explicit conflict", () => {
  const { store, db, sessionId } = legacyStore();
  const summaryOf = () =>
    db.prepare("SELECT summary, work_summary_json FROM sessions WHERE id = ?").get(sessionId) as Any;
  const before = JSON.stringify(summaryOf());
  const counts = () =>
    JSON.stringify([
      db.prepare("SELECT COUNT(*) AS n FROM session_summary_updates").get(),
      db.prepare("SELECT COUNT(*) AS n FROM session_work_summary_updates").get(),
    ]);
  const rows = counts();
  const summary = (key: string, mode: "append" | "replace", text: string, extra: Any = {}) =>
    store.updateSessionSummary({ sessionId, idempotencyKey: key, mode, summary: text, ...extra } as never) as Any;

  for (const [key, mode, text] of [
    ["leg-s", "append", "Legacy appended note."],
    ["leg-b", "append", "B <private>x</private>"],
    ["leg-r", "replace", "Legacy replaced."],
  ] as const) {
    const again = summary(key, mode, text);
    expect([key, again.outcome, again.duplicate]).toEqual([key, "summary_updated", true]);
  }
  const work = store.updateSessionWorkSummary(
    {
      sessionId,
      idempotencyKey: "leg-w",
      mode: "patch",
      workSummary: { outcomes: ["Legacy outcome"] },
    } as never,
    "web",
  ) as Any;
  expect([work.outcome, work.duplicate]).toEqual(["work_summary_updated", true]);

  // Not confirmable by the old rule: another text, or a request with a selection (none existed then).
  const other = summary("leg-s", "append", "Another note.");
  expect(other.outcome).toBe("summary_update_idempotency_conflict");
  expect(other.reason).toContain("舊版");
  const revision = (store.getSessionById(sessionId) as Any).writeRevision;
  const selected = summary("leg-r", "replace", "Legacy replaced.", {
    privateSelection: { baseVersion: revision, blocks: [] },
  });
  expect(selected.outcome).toBe("summary_update_idempotency_conflict");
  const otherWork = store.updateSessionWorkSummary(
    {
      sessionId,
      idempotencyKey: "leg-w",
      mode: "patch",
      workSummary: { outcomes: ["Else"] },
    } as never,
    "web",
  ) as Any;
  expect(otherWork.outcome).toBe("work_summary_update_idempotency_conflict");
  // A save under a key an update of before holds is refused as well.
  const save = (store as Any).saveSessionEdits(
    {
      sessionId,
      idempotencyKey: "leg-s",
      title: "X",
      baseVersion: revision,
    },
    "web",
  );
  expect(save.outcome).toBe("session_edits_idempotency_conflict");

  expect(JSON.stringify(summaryOf())).toBe(before);
  expect(counts()).toBe(rows);
});

it("an export and import carries the prints: the same request replays on the other device, another conflicts", () => {
  const f = fixture();
  const owner = f.project("carry");
  const sessionId = f.finalize(owner, "carry", { completedAt: "2031-03-01T00:00:00.000Z", files: ["src/a.ts"] });
  const text = "C <private>x</private>";
  const request = (revision: string) =>
    ({
      sessionId,
      idempotencyKey: "carry-1",
      mode: "replace",
      summary: text,
      privateSelection: { baseVersion: revision, blocks: [{ start: 2, end: text.length }] },
    }) as never;
  const revision = (f.store.getSessionById(sessionId) as Any).writeRevision as string;
  const first = f.store.updateSessionSummary(request(revision)) as Any;
  expect(first.outcome).toBe("summary_updated");
  const bundle = f.store.exportProjectData({ projectIds: [owner.id] });
  const target = fixture();
  target.store.importProjectData({ bundle, remap: [] } as never);
  target.store.updateProject(owner.id, { status: "tracked" });
  const again = target.store.updateSessionSummary(request(revision)) as Any;
  expect([again.outcome, again.duplicate, again.redactions?.total]).toEqual(["summary_updated", true, 1]);
  const other = target.store.updateSessionSummary({
    sessionId,
    idempotencyKey: "carry-1",
    mode: "replace",
    summary: text,
  } as never) as Any;
  expect(other.outcome).toBe("summary_update_idempotency_conflict");
});
