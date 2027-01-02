// A projection's version moves only with the schema's (#659): a permanent deletion is refused by a projection stored at
// a higher version than the process runs, and only a newer schema keeps such a process from writing at all.
import { describe, expect, it } from "vitest";
import { PROJECTIONS } from "../../packages/storage/src/projector/projections.js";
import { SCHEMA_MIGRATION_VERSIONS } from "../../packages/storage/src/schema-migrations.js";

/**
 * The projection versions each schema runs. A new projection version goes under a new migration, never into an entry
 * a release has shipped.
 */
const VERSIONS_AT: Readonly<Record<number, Readonly<Record<string, number>>>> = {
  77: { session_paths: 1, search: 2 },
  78: { session_paths: 2, search: 2 },
  79: { session_paths: 2, search: 2, session_text: 1 },
  80: { session_paths: 3, search: 2, session_text: 1 },
  84: { session_paths: 4, search: 2, session_text: 1 },
  85: { session_paths: 5, search: 3, session_text: 1, knowledge_page_state: 2 },
  97: { session_paths: 5, search: 3, session_text: 2, knowledge_page_state: 2 },
  99: { session_paths: 5, search: 4, session_text: 4, knowledge_page_state: 2 },
};

describe("projection versions", () => {
  const schemas = Object.keys(VERSIONS_AT).map(Number);

  it("are those pinned for the newest schema that pins any", () => {
    const running = Object.fromEntries(PROJECTIONS.map((projection) => [projection.name, projection.version]));
    expect(running).toEqual(VERSIONS_AT[Math.max(...schemas)]);
  });

  it("are pinned under migrations that exist, each entry newer in some projection than the one before", () => {
    expect(schemas.filter((version) => !SCHEMA_MIGRATION_VERSIONS.includes(version))).toEqual([]);
    for (const [earlier, later] of schemas.slice(1).map((version, at) => [schemas[at]!, version])) {
      const [before, after] = [VERSIONS_AT[earlier!]!, VERSIONS_AT[later!]!];
      expect(Object.keys(after).some((name) => after[name]! > (before[name] ?? 0))).toBe(true);
      expect(Object.keys(before).filter((name) => (after[name] ?? 0) < before[name]!)).toEqual([]);
    }
  });
});
