// What a key an import brings does to later calls, today and under the rules compared in #659.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  arriving,
  bringIn,
  deleteForGood,
  exportOf,
  finalizedId,
  finalizeUnderKey,
  firstComputer,
  nextComputer,
  partsOf,
  record,
  summaries,
  type Computer,
  type KeyRule,
} from "../helpers/two-computers.js";

const move = (from: Computer, into: Computer, rule: KeyRule) =>
  bringIn(into, arriving(into.f.db, exportOf(from), rule));

function pair(): [Computer, Computer] {
  const a = firstComputer();
  return [a, nextComputer(a)];
}

function cancelledReport(on: Computer): string {
  const made = on.f.store.createReportSynthesisRequest({ period: "day", date: "2026-01-02", projectId: on.id });
  if (made.outcome !== "report_synthesis_request") throw new Error(made.outcome);
  on.f.store.cancelReportSynthesisRequest(made.request.id);
  return made.request.id;
}

describe("today", () => {
  it("a call under the key of an imported finished Session is refused, so its order with the import matters", () => {
    const [a, b] = pair();
    const idA = record(a, "one");
    bringIn(b, exportOf(a));

    expect(finalizeUnderKey(b, "two")).toMatchObject({ outcome: "idempotency_conflict", cause: "unconfirmed" });
    expect(summaries(b)).toEqual({ [idA]: "Summary one." });
  });

  it("another work under the key of an imported start record takes that record over", () => {
    const [a, b] = pair();
    const started = finalizedId(finalizeUnderKey(a, "one", "in_progress"));
    bringIn(b, exportOf(a));

    expect(finalizedId(finalizeUnderKey(b, "two"))).toBe(started);
    expect(summaries(b)).toEqual({ [started]: "Summary two." });
  });

  it("a deleted Session is made again by a call under its key", () => {
    const [a] = pair();
    const deleted = record(a, "one");
    deleteForGood(a, deleted);

    const again = finalizedId(finalizeUnderKey(a, "one"));
    expect(again).not.toBe(deleted);
  });

  it("the other computer's Session under the key of a deleted one arrives", () => {
    const [a, b] = pair();
    deleteForGood(a, record(a, "one"));
    const idB = record(b, "two");

    bringIn(a, exportOf(b));
    expect(summaries(a)).toEqual({ [idB]: "Summary two." });
  });
});

describe("two finished Sessions under one key", () => {
  it.each<KeyRule>(["yield", "own id"])(
    "%s: they stand on both with every part, and each call sent again answers its own",
    (rule) => {
      const [a, b] = pair();
      const idA = record(a, "one");
      const idB = record(b, "two");
      const both = { [idA]: "Summary one.", [idB]: "Summary two." };

      for (const [from, into, coming] of [
        [a, b, idA],
        [b, a, idB],
        [a, b, idA],
      ] as const) {
        const preview = move(from, into, rule);
        expect(preview.conflictDetails).toEqual([]);
        expect(partsOf(into, coming)).toEqual(partsOf(from, coming));
        expect(summaries(into)).toEqual(both);
      }
      expect(finalizeUnderKey(a, "one")).toMatchObject({ duplicate: true, session: { id: idA } });
      expect(finalizeUnderKey(b, "two")).toMatchObject({ duplicate: true, session: { id: idB } });
    },
  );
});

describe("yield: a key taken here is replaced by the row's id", () => {
  it("an imported start record is completed under its key and comes home complete", () => {
    const [a, b] = pair();
    const started = finalizedId(finalizeUnderKey(a, "one", "in_progress"));
    move(a, b, "yield");
    expect(finalizedId(finalizeUnderKey(b, "one, finished"))).toBe(started);

    move(b, a, "yield");
    expect(summaries(a)).toEqual({ [started]: "Summary one, finished." });
  });

  it("two imported start records on a third computer: the order says which one the key completes", () => {
    const completed = ([first, second]: [0 | 1, 0 | 1]) => {
      const [a, b] = pair();
      const c = nextComputer(a);
      const ids = [finalizedId(finalizeUnderKey(a, "one", "in_progress"))];
      ids.push(finalizedId(finalizeUnderKey(b, "two", "in_progress")));
      for (const from of [first, second]) move([a, b][from]!, c, "yield");
      expect(Object.keys(summaries(c)).sort()).toEqual([...ids].sort());
      return ids.indexOf(finalizedId(finalizeUnderKey(c, "one, finished")));
    };
    expect(completed([0, 1])).toBe(0);
    expect(completed([1, 0])).toBe(1);
  });
});

describe("own id: every arriving key is replaced by the row's id", () => {
  it("leaves an imported start record open and makes a second Session", () => {
    const [a, b] = pair();
    const started = finalizedId(finalizeUnderKey(a, "one", "in_progress"));
    move(a, b, "own id");

    const finished = finalizedId(finalizeUnderKey(b, "one, finished"));
    expect(summaries(b)).toEqual({ [started]: "Summary one.", [finished]: "Summary one, finished." });
  });

  it("offers a handoff file again that the other computer imported, where the file's key does not", () => {
    const decisionUnder = (rule: KeyRule) => {
      const [a, b] = pair();
      for (const { root } of [a, b]) {
        const directory = join(root, ".openspec/handoffs");
        mkdirSync(directory, { recursive: true });
        writeFileSync(
          join(directory, "one.md"),
          "# Fictional handoff\n\nStatus: completed\nDate: 2026-01-01\n\n## Summary\n\nDone.\n",
        );
      }
      const applied = a.f.store.importHandoffs({
        projectRoot: a.root,
        sourcePaths: [".openspec/handoffs/one.md"],
      });
      expect(applied).toMatchObject({ imported: [{}] });
      move(a, b, rule);
      const preview = b.f.store.previewHandoffImport({ projectRoot: b.root });
      return "items" in preview ? preview.items.map(({ decision }) => decision) : preview;
    };
    expect(decisionUnder("yield")).toEqual(["already_imported"]);
    expect(decisionUnder("own id")).toEqual(["eligible"]);
  });

  it("breaks the retry of a report the other computer retried, where the file's key does not", () => {
    const retryUnder = (rule: KeyRule) => {
      const [a, b] = pair();
      const requestId = cancelledReport(a);
      move(a, b, rule);
      const retried = a.f.store.retryReportSynthesisRequest(requestId);
      if (retried.outcome !== "report_synthesis_request_retried") throw new Error(retried.outcome);
      a.f.store.cancelReportSynthesisRequest(retried.request.id);
      move(a, b, rule);
      return () => b.f.store.retryReportSynthesisRequest(requestId);
    };
    expect(retryUnder("yield")()).toMatchObject({ duplicate: true });
    expect(retryUnder("own id")).toThrow(/UNIQUE constraint failed: report_synthesis_requests\.id/);
  });
});

describe("blind id: a row that is here takes the file's key too", () => {
  it("makes a second Session of a call sent again after its own record came home", () => {
    const [a, b] = pair();
    const started = finalizedId(finalizeUnderKey(a, "one", "in_progress"));
    move(a, b, "yield");
    finalizeUnderKey(b, "one, finished");

    move(b, a, "blind id");
    expect(finalizedId(finalizeUnderKey(a, "one, finished"))).not.toBe(started);
  });
});
