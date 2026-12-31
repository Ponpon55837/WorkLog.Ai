import type { NextStepStatus, SessionDecisionRecord } from "@work-intelligence/core";
import { describe, expect, it } from "vitest";
import { closesOpenStep, replacesUserDecision } from "../../../apps/web/src/utils/list-edit-effects.js";

const decision = (position: number, text: string, more: Partial<SessionDecisionRecord> = {}) =>
  ({ id: `d${position}`, position, text, origin: "user_requested", ...more }) as SessionDecisionRecord;

describe("replacesUserDecision", () => {
  const known = [
    decision(0, "Keep amounts in cents"),
    decision(1, "Name files by date", { origin: "agent_autonomous" }),
    decision(2, "Ask before a release", { retiredAt: "2026-01-01T00:00:00.000Z" }),
  ];
  const kept = "Keep amounts in cents\nName files by date";

  it.each([
    ["the words as they were", kept, false],
    ["another order", "Name files by date\nKeep amounts in cents", false],
    ["only white space and the last full stop", "Keep  amounts in cents.\nName files by date", false],
    ["one the user made, reworded", "Keep amounts in whole cents\nName files by date", true],
    ["one an Agent made, reworded", "Keep amounts in cents\nName files by day", false],
    ["one more line", `${kept}\nShow the total first`, false],
    ["a line taken away", "Name files by date", false],
    ["words the Session held before", "Ask before a release\nName files by date", false],
  ])("%s", (_name, text, expected) => {
    expect(replacesUserDecision(text, known)).toBe(expected);
  });
});

describe("closesOpenStep", () => {
  const steps = ["Check the export on a phone", "Write the upgrade note", "Measure the first load"];
  const statuses: NextStepStatus[] = [{ status: "pending" }, { status: "completed" }, { status: "unknown" }];

  it.each([
    ["the lines as they were", steps, false],
    ["another order", [...steps].reverse(), false],
    ["an open step taken away", steps.slice(1), true],
    ["a done step taken away", [steps[0]!, steps[2]!], false],
    ["a step whose status is not known taken away", steps.slice(0, 2), false],
    ["an open step reworded", ["Check the export on a small phone", ...steps.slice(1)], false],
    ["an open step replaced by other work", ["Rename the settings page", ...steps.slice(1)], true],
    ["one more line", [...steps, "Rename the settings page"], false],
  ])("%s", (_name, lines, expected) => {
    expect(closesOpenStep(lines.join("\n"), steps, statuses)).toBe(expected);
  });

  it("says nothing where no status was read", () => {
    expect(closesOpenStep("", steps, undefined)).toBe(false);
  });

  it("keeps the open one of two lines with the same words", () => {
    const twice = ["Check the export", "Check the export"];
    expect(closesOpenStep(twice[0]!, twice, [{ status: "completed" }, { status: "pending" }])).toBe(false);
    expect(closesOpenStep(twice[0]!, twice, [{ status: "pending" }, { status: "pending" }])).toBe(true);
  });
});
