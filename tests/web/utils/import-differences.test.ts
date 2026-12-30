import { describe, expect, it } from "vitest";
import type { ImportSide, ImportTake, ImportTakenCounts } from "@work-intelligence/core";
import {
  NO_DIFFERENCE_CHOICES,
  countDifferences,
  pickedIn,
  sentChoices,
  sharedRule,
  takenCounts,
  waitingRows,
  chosenSide,
  withPick,
  withRule,
  withoutPicks,
  type DifferenceChoices,
  type DifferenceScope,
} from "../../../apps/web/src/utils/import-differences.js";
import {
  DifferencesServer,
  differenceRow,
  manyDifferences,
  sideTaken,
} from "../../helpers/import-differences-server.js";

const ALL: DifferenceScope = { projectId: "", table: "" };

function differencesOf(rows: Parameters<typeof differenceRow>[1][], strategy: "newer-wins" | "merge" = "newer-wins") {
  const listed = rows.map((parts, index) => differenceRow(index, parts));
  const differences = new DifferencesServer(listed).preview({ strategy }).differences;
  if (!differences) throw new Error("Expected differences");
  return { listed, differences };
}

/** A repeatable sequence of whole numbers below `limit`. */
function sequence(seed: number): (limit: number) => number {
  let state = seed;
  return (limit) => {
    state = (state * 48_271) % 2_147_483_647;
    return state % limit;
  };
}

describe("the side a row takes", () => {
  it.each<[ImportSide | null, ImportTake, ImportSide | "undecided"]>([
    ["file", "newer", "file"],
    ["local", "newer", "local"],
    [null, "newer", "undecided"],
    ["file", "undecided", "undecided"],
    [null, "local", "local"],
    [null, "file", "file"],
    ["local", "file", "file"],
  ])("newer %s with the rule %s is %s", (newer, take, side) => {
    const { listed, differences } = differencesOf([{ newer }]);
    const choices = withRule(differences, NO_DIFFERENCE_CHOICES, ALL, take);
    expect(chosenSide(differences, choices, listed[0]!)).toBe(side);
  });

  it("starts from what the API preselected", () => {
    const { listed, differences } = differencesOf([{ newer: "file" }], "merge");
    expect(chosenSide(differences, NO_DIFFERENCE_CHOICES, listed[0]!)).toBe("undecided");
  });
});

describe("a choice for many rows", () => {
  it("covers its project and kind alone, and leaves what was picked", () => {
    const { listed, differences } = differencesOf([
      { newer: "file" },
      { newer: "file", projectId: "orchard" },
      { newer: "file", projectId: "orchard", table: "knowledge" },
      { newer: "file", projectId: "orchard" },
    ]);
    const scope: DifferenceScope = { projectId: "orchard", table: "sessions" };
    const picked = withPick(NO_DIFFERENCE_CHOICES, listed[3]!, "file");
    const choices = withRule(differences, picked, scope, "local");
    expect(listed.map((row) => chosenSide(differences, choices, row))).toEqual(["file", "local", "file", "file"]);
    expect([sharedRule(differences, choices, scope), sharedRule(differences, choices, ALL)]).toEqual(["local", null]);
    expect([pickedIn(choices, scope), pickedIn(choices, { projectId: "hive", table: "" })]).toEqual([1, 0]);
    const followed = withoutPicks(choices, scope);
    expect(chosenSide(differences, followed, listed[3]!)).toBe("local");
  });
});

describe("rows whose answer is taken only with that of others", () => {
  function tied(on: readonly number[]) {
    const rows = [
      differenceRow(0, { newer: null }),
      differenceRow(1, { newer: "file", table: "session_decisions" }),
      differenceRow(2, { newer: null, table: "session_decisions" }),
    ];
    const tie = { waiting: rows.slice(1), on: on.map((index) => rows[index]!) };
    const { differences } = new DifferencesServer(rows, {}, [tie]).preview({ strategy: "newer-wins" });
    const told = (choices: DifferenceChoices) => [
      takenCounts(differences!, choices),
      [...waitingRows(differences!, choices).values()],
    ];
    return { rows, told };
  }

  it("count as not chosen until the Session has a side", () => {
    const { rows, told } = tied([0]);
    expect(told(NO_DIFFERENCE_CHOICES)).toEqual([{ file: 0, local: 0, undecided: 3 }, ["session", "session"]]);
    const one = withPick(NO_DIFFERENCE_CHOICES, rows[2]!, "local");
    expect(told(one)).toEqual([{ file: 0, local: 0, undecided: 3 }, ["session", "session"]]);
    expect(told(withPick(one, rows[0]!, "file"))).toEqual([{ file: 2, local: 1, undecided: 0 }, []]);
  });

  it("count as not chosen until each decision has a side, where the Session is no question", () => {
    const { rows, told } = tied([1, 2]);
    expect(told(NO_DIFFERENCE_CHOICES)).toEqual([{ file: 0, local: 0, undecided: 3 }, ["decisions", "decisions"]]);
    const all = withPick(NO_DIFFERENCE_CHOICES, rows[2]!, "local");
    expect(told(all)).toEqual([{ file: 1, local: 1, undecided: 1 }, []]);
  });

  it("count as not chosen whatever is answered, where nobody is asked about the Session", () => {
    const { rows, told } = tied([]);
    const all = rows.reduce((choices, row) => withPick(choices, row, "file"), NO_DIFFERENCE_CHOICES);
    expect(told(all)).toEqual([{ file: 1, local: 0, undecided: 2 }, ["session", "session"]]);
  });
});

describe("the counts and what is sent", () => {
  it("agree with every row taken one by one, after any choices", () => {
    const rows = manyDifferences(1_240);
    const differences = new DifferencesServer(rows).preview({ strategy: "newer-wins" }).differences!;
    const next = sequence(7);
    const takes: ImportTake[] = ["newer", "local", "file"];
    let choices: DifferenceChoices = NO_DIFFERENCE_CHOICES;
    for (let step = 0; step < 60; step += 1) {
      const row = rows[next(rows.length)]!;
      const scope: DifferenceScope = {
        projectId: next(2) ? row.projectId : "",
        table: next(2) ? row.table : "",
      };
      const act = next(8);
      if (act === 0) choices = withRule(differences, choices, scope, takes[next(3)]!);
      else if (act === 1) choices = withoutPicks(choices, scope);
      else choices = withPick(choices, row, next(2) ? "local" : "file");

      const sent = { choices: sentChoices(differences, choices) };
      const taken: ImportTakenCounts = { file: 0, local: 0, undecided: 0 };
      for (const each of rows) {
        const side = sideTaken(each, sent);
        taken[side] += 1;
        if (side !== chosenSide(differences, choices, each)) throw new Error(`Step ${step}: ${each.id} differs`);
      }
      expect(takenCounts(differences, choices)).toEqual(taken);
      expect(taken.file + taken.local + taken.undecided).toBe(countDifferences(differences));
    }
  });
});
