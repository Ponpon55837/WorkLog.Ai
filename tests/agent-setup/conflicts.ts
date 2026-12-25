import type { AgentSetupPlan } from "@work-intelligence/agent-setup";
import { expect } from "vitest";

/** Every conflict of a plan, batch and unit alike: empty only when nothing at all is refused. */
export function allConflicts(plan: AgentSetupPlan): string[] {
  return [...plan.conflicts, ...plan.units.flatMap((unit) => unit.conflicts)];
}

/** The reasons units are left alone, in a plan the batch itself does not refuse. */
export function unitConflicts(plan: AgentSetupPlan): string[] {
  expect(plan.conflicts).toEqual([]);
  return plan.units.flatMap((unit) => unit.conflicts);
}

/** The units the plan writes, in plan order. */
export function writtenUnits(plan: AgentSetupPlan): string[] {
  return plan.units.filter((unit) => unit.changed).map((unit) => unit.id);
}

/** Every install-record entry of the given units' components, as the record file holds them. */
export function recordEntries(manifestText: string, ids: RegExp): unknown[] {
  const { components } = JSON.parse(manifestText) as { components: { id: string }[] };
  return components.filter((entry) => ids.test(entry.id));
}
