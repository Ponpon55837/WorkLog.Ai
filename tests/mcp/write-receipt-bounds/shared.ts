import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { plain, times, wide, type Path, type World } from "./harness.js";

/** Paths several operations share: the refusals that answer with project facts instead of writing. */

/** An unregistered folder with five tracked projects inside it: the widest `matchingProjects` hint. */
export function unregisteredPath(operation: string, args: Record<string, unknown>): Path {
  return {
    name: "unregistered folder, five matching projects",
    outcome: "skipped",
    run: (world) => {
      const parent = world.folder();
      for (const index of times(5, (value) => value)) {
        const root = join(parent, `${index}-${"p".repeat(120)}`);
        mkdirSync(root);
        const project = world.store.addProject(wide(119) + index, root);
        world.store.updateProject(project.id, { status: "tracked" });
      }
      return world.call(operation, { ...args, projectRoot: parent });
    },
  };
}

/** Five sections of twenty items of 4,000 units: the largest `workSummary` one write can store. */
export function fullWorkSummary(overrides: Record<string, unknown> = {}) {
  const section = (label: string) => times(20, (index) => `${label} ${index} ${plain(3_980)}`);
  return {
    outcomes: section("outcome"),
    scope: section("scope"),
    decisions: section("decision"),
    verification: section("verification"),
    nextSteps: section("next step"),
    ...overrides,
  };
}

/** The largest stored Session record the update operations can answer with. */
export function fullSession(key: string, overrides: Record<string, unknown> = {}) {
  return {
    title: wide(300),
    summary: wide(20_000),
    workSummary: fullWorkSummary(),
    changedFiles: times(200, (index) => `src/${key}/${index}/${plain(960)}.ts`),
    verification: {
      status: "passed",
      summary: wide(2_000),
      gaps: times(10, (index) => `${index}${wide(299)}`),
    },
    ...overrides,
  };
}

export const hours = (count: number): string => new Date(Date.UTC(2026, 0, 1) + count * 3_600_000).toISOString();

export function seedMany(world: World, count: number, make: (index: number) => Record<string, unknown> = () => ({})) {
  return times(count, (index) => world.seedSession(`seed-${index}`, { completedAt: hours(index), ...make(index) }).id);
}
