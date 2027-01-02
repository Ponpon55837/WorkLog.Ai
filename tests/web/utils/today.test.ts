import { describe, expect, it } from "vitest";
import type { WorkSessionRecord } from "../../../packages/core/src/index.js";
import { completedToday, weekDates, weekRange, weekTotal } from "../../../apps/web/src/utils/today.js";
import { localDate, toDateInputValue } from "../../../apps/web/src/utils/format.js";

const days = (dates: Date[]) => dates.map((date) => toDateInputValue(date));

/** A record finished at local noon of `date`. */
function record(id: string, date: string, projectId = "p1"): WorkSessionRecord {
  return { id, projectId, completedAt: new Date(`${date}T12:00:00`).toISOString() } as WorkSessionRecord;
}

describe("today's week", () => {
  it("runs Monday to Sunday around the day, across a month and a year", () => {
    expect(days(weekDates(localDate("2026-12-25")))).toEqual([
      "2026-12-21",
      "2026-12-22",
      "2026-12-23",
      "2026-12-24",
      "2026-12-25",
      "2026-12-26",
      "2026-12-27",
    ]);
    // A Sunday belongs to the week that started six days before it.
    expect(days(weekDates(localDate("2027-01-03")))[0]).toBe("2026-12-28");
    expect(days(weekDates(localDate("2026-12-25"), 1))[0]).toBe("2026-12-14");
  });

  it("counts the week's finished Sessions, without the ones still in progress", () => {
    expect(weekRange(localDate("2026-12-25"))).toEqual({ from: "2026-12-21", to: "2026-12-27" });
    expect(weekTotal([{ sessions: 2 }, { sessions: 3, inProgress: 2 }])).toBe(3);
    expect(weekTotal([])).toBe(0);
  });
});

describe("completedToday", () => {
  const recent = [record("a", "2026-12-25"), record("b", "2026-12-25", "p2"), record("c", "2026-12-24")];

  it("keeps today's records of the chosen project", () => {
    expect(completedToday(recent, "2026-12-25", "", 6).sessions.map((item) => item.id)).toEqual(["a", "b"]);
    expect(completedToday(recent, "2026-12-25", "p2", 6).sessions.map((item) => item.id)).toEqual(["b"]);
  });

  it("says the list may miss some only when the read is full and still on today", () => {
    expect(completedToday(recent, "2026-12-25", "", 3).truncated).toBe(false);
    expect(completedToday(recent.slice(0, 2), "2026-12-25", "", 2).truncated).toBe(true);
    expect(completedToday(recent.slice(0, 2), "2026-12-25", "", 6).truncated).toBe(false);
    expect(completedToday([], "2026-12-25", "", 0).truncated).toBe(false);
    // One in progress is not listed and still took a place.
    const open = { ...record("o", "2026-12-25"), verification: { status: "in_progress" } } as WorkSessionRecord;
    expect(completedToday([open, recent[0]!], "2026-12-25", "", 2)).toEqual({ sessions: [recent[0]], truncated: true });
    // Records dated after today take places too.
    const later = [record("z", "2099-01-01"), record("y", "2099-01-01")];
    expect(completedToday(later, "2026-12-25", "", 2)).toEqual({ sessions: [], truncated: true });
  });
});
