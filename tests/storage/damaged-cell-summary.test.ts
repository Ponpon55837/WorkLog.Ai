/*
 * A person or an Agent mends a work summary that cannot be read: all five sections are sent, without one decision and
 * one next step that were listed before. What was listed cannot be known, so neither may be taken for given up: both may
 * leave their lists only while the step is still pending, the decision is still a row, and the answer says how many of
 * each were kept so. Exactly one event keeps the text that was replaced.
 */
import { isDeepStrictEqual } from "node:util";
import { afterAll, beforeAll, expect, it } from "vitest";
import { DamagedWorlds, MARK, damageCell, keeps } from "../helpers/damaged-cell.js";
import { tryCells, type Cell } from "../helpers/damaged-cell-known.js";
import { PROJECT_TEXT } from "../helpers/write-world.js";

let worlds: DamagedWorlds;
beforeAll(() => {
  worlds = new DamagedWorlds();
});
afterAll(() => worlds.close());

const text = (word: string) => `${word} ${PROJECT_TEXT}`;
const SENT = {
  outcomes: ["Mended."],
  scope: [],
  decisions: [text("One"), text("Two")],
  verification: [],
  nextSteps: [text("Paint the")],
};
/** How much `SENT` leaves off the lists of the Session; a step that a cleanup or a person holds is counted as held. */
const KEPT = { items: 1, decisions: 1 };

/** What the write lost, "" for nothing. */
function lostBy(source: "agent" | "web", { column, damage, row }: Cell): string | undefined {
  const { user, ids } = worlds.open();
  user.cancelAgentReviewRequest(ids.review!); // An open review holds its decisions whatever a write says.
  const db = user.databaseHandle;
  const hit = damageCell(db, column, damage, row);
  if (!hit) return undefined;
  expect(hit.record.id).toBe(ids.first);
  const input = { sessionId: ids.first!, idempotencyKey: "mend", mode: "replace", workSummary: SENT } as const;
  const result = user.updateSessionWorkSummary(input, source);
  if (result.outcome !== "work_summary_updated") return `answers ${result.outcome}`;
  const { items = 0, decisions = 0 } = result.keptUnlisted ?? {};
  const told = { items: items + (result.outstandingItems?.held ?? 0), decisions };
  const decision = db.prepare("SELECT 1 FROM session_decisions WHERE session_id = ? AND text = ?");
  const item = db.prepare("SELECT status FROM outstanding_items WHERE text = ?").get(text("Oil the"));
  const kept = db
    .prepare("SELECT COUNT(*) AS n FROM work_events WHERE json_extract(details_json, '$.previous.unreadable') = ?")
    .get(hit.text);
  return [
    ...(decision.get(ids.first!, text("Three")) ? [] : ["deletes the decision"]),
    ...(item?.status === "pending" ? [] : [`turns the next step ${String(item?.status)}`]),
    ...(isDeepStrictEqual(told, KEPT) ? [] : [`says ${JSON.stringify(told)} were kept`]),
    ...(hit.text.includes(MARK) && !keeps(db, MARK) ? ["loses the bad text"] : []),
    ...(kept?.n === 1 ? [] : [`has ${String(kept?.n)} events with the bad text`]),
  ].join("; ");
}

it.each(["agent", "web"] as const)("mends an unreadable work summary (%s)", async (source) => {
  const which = { rows: ["first"], start: 0 } as const;
  await tryCells(`mends a work summary (${source})`, ["sessions.work_summary_json"], which, (cell) =>
    lostBy(source, cell),
  );
});
