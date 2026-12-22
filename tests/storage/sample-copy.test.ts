import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import type { ProjectRecord } from "../../packages/core/src/index.js";
import { canonicalizeProjectRoot, ProjectPolicyGate } from "../../packages/project-policy/src/index.js";
import { copySample } from "../helpers/sample-copy.js";

const FIXTURES = join(import.meta.dirname, "../fixtures");
const SAMPLES = [
  ...readdirSync(join(FIXTURES, "upgrade"))
    .filter((name) => name.endsWith(".sqlite"))
    .map((name) => join(FIXTURES, "upgrade", name)),
  join(FIXTURES, "time-hashes", "schema-46.sqlite"),
];

function projects(path: string): Array<{ id: string; root_path: string; status: string }> {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return db.prepare("SELECT id, root_path, status FROM projects ORDER BY id").all() as Array<{
      id: string;
      root_path: string;
      status: string;
    }>;
  } finally {
    db.close();
  }
}

describe("a copy of a committed sample", () => {
  it.each(SAMPLES.map((sample) => [sample.slice(FIXTURES.length + 1), sample] as const))(
    "%s names, for each project, a folder of this machine the project policy finds it by",
    (_name, sample) => {
      const recorded = projects(sample);
      expect(recorded.length).toBeGreaterThan(0);
      const copy = copySample(sample);
      const copied = projects(copy.databasePath);
      expect(copied.map((project) => project.id)).toEqual(recorded.map((project) => project.id));
      expect([...copy.roots.keys()].sort()).toEqual(recorded.map((project) => project.root_path).sort());
      const gate = new ProjectPolicyGate({
        readProjectByRootPath: (root) => {
          const project = copied.find(({ root_path }) => root_path === root) as unknown as ProjectRecord | undefined;
          return project && { project, grant: { checkoutRoot: null, followWorktrees: false } };
        },
      });
      const home = canonicalizeProjectRoot(copy.directory);
      for (const project of copied) {
        expect(statSync(project.root_path).isDirectory(), project.root_path).toBe(true);
        expect(project.root_path.startsWith(home), project.root_path).toBe(true);
        expect(copy.roots.get(recorded.find((entry) => entry.id === project.id)!.root_path)).toBe(project.root_path);
        expect(gate.check(project.root_path).project).toMatchObject({ id: project.id });
      }
    },
  );
});
