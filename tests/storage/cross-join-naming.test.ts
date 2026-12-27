import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { scanCrossJoins, unnamedCrossJoins } from "../helpers/cross-join-scan.js";

const repositoryRoot = fileURLToPath(new URL("../..", import.meta.url));

/**
 * Unnamed `CROSS JOIN`s that may stay, each with its reason. The list only shrinks: an entry goes when its join is
 * named, and `CEILING` goes down with it; no entry is added (docs/architecture.md, "資料庫沒有規劃器統計").
 */
const ALLOWED: ReadonlyArray<{ file: string; joined: string; reason: string }> = [];
const CEILING = 0;

describe("CROSS JOIN naming", () => {
  it("names the index of every table a CROSS JOIN joins in packages/storage/src", () => {
    const found = scanCrossJoins(repositoryRoot);
    const allowed = (entry: { file: string; joined: string }) =>
      ALLOWED.some((item) => item.file === entry.file && item.joined === entry.joined);
    expect(found.filter((entry) => !allowed(entry))).toEqual([]);
    // An entry no longer found is removed, so the list cannot hold room for a new one.
    expect(
      ALLOWED.filter((item) => !found.some((entry) => entry.file === item.file && entry.joined === item.joined)),
    ).toEqual([]);
    expect(ALLOWED.every((item) => item.reason.trim().length > 0)).toBe(true);
    expect(ALLOWED.length).toBeLessThanOrEqual(CEILING);
  });

  it("flags a joined table without a named index, and only that", () => {
    // Wrong implementations the scan must catch: a bare table, a table with an alias on the next line, a constant
    // that is not a named index, and the same written across lines.
    expect(unnamedCrossJoins("`FROM a CROSS JOIN sessions s ON s.id = a.id`")).toEqual(["sessions s ON s.id = a.id`"]);
    expect(unnamedCrossJoins("`FROM a CROSS\n  JOIN projects p ON p.id = a.project_id`")).toHaveLength(1);
    expect(unnamedCrossJoins('const T = "sessions s";\n`FROM a CROSS JOIN ${T} ON s.id = a.id`')).toHaveLength(1);
    expect(unnamedCrossJoins("`FROM a CROSS JOIN ${table} ON x`")).toHaveLength(1);
    expect(unnamedCrossJoins("`FROM a CROSS JOIN (SELECT id FROM sessions) s ON s.id = a.id`")).toHaveLength(1);
    // Accepted: a named index, a module constant that is one, and a bound list.
    expect(unnamedCrossJoins('`FROM a CROSS JOIN ${throughIndex("idx", "s")} ON s.id = a.id`')).toEqual([]);
    expect(unnamedCrossJoins('`FROM f CROSS JOIN ${byRowid("search_raw_chunks", "c")} ON c.id = f.rowid`')).toEqual([]);
    expect(unnamedCrossJoins("`FROM f CROSS JOIN search_raw_chunks c NOT INDEXED ON c.id = f.rowid`")).toHaveLength(1);
    expect(unnamedCrossJoins('const S = throughIndex("idx", "s");\n`FROM a CROSS JOIN ${S} ON s.id = a.id`')).toEqual(
      [],
    );
    expect(unnamedCrossJoins("`FROM json_each(?) n CROSS JOIN json_each(?) c`")).toEqual([]);
    expect(unnamedCrossJoins('`FROM r CROSS JOIN ${TRACKED_PROJECT_OF("r.project_id")}`')).toEqual([]);
    expect(unnamedCrossJoins('`FROM o CROSS JOIN ${perTrackedProject("idx", "r")} AND r.status = o.value`')).toEqual(
      [],
    );
    expect(unnamedCrossJoins('`FROM o CROSS JOIN ${trackedProjects("idx", "r")} AND r.status = o.value`')).toHaveLength(
      1,
    );
    // A common table expression of the file is accepted; a table that only shares a word with one is not.
    expect(
      unnamedCrossJoins("`WITH top AS (SELECT 1) SELECT * FROM latest CROSS JOIN top ON +top.a = latest.a`"),
    ).toEqual([]);
    expect(
      unnamedCrossJoins("`WITH top AS (SELECT 1) SELECT * FROM latest CROSS JOIN sessions s ON s.id = latest.a`"),
    ).toHaveLength(1);
    expect(unnamedCrossJoins("`SELECT * FROM latest CROSS JOIN top ON +top.a = latest.a`")).toHaveLength(1);
    // Prose in a comment is not a query.
    expect(unnamedCrossJoins(" * (`FROM projects p CROSS JOIN t ON t.project_id = p.id`)")).toEqual([]);
  });
});
