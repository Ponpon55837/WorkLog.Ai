import type { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { applySchemaMigrations } from "../../packages/storage/src/schema-migrations.js";
import { settleLinks, type LinkRow } from "../../packages/storage/src/session-link-merge.js";
import { fixture, at } from "../helpers/repro-fixture.js";
import { undoMigrationsAfter } from "../helpers/schema-migration-fixture.js";
import { LAST_RELEASED_SCHEMA_VERSION } from "../helpers/schema-versions.js";

/** A database of an older schema with Sessions `a` to `h` and no link. */
function olderDatabase(version: number) {
  const f = fixture();
  const owner = f.project("links");
  const names = ["a", "b", "c", "d", "e", "f", "g", "h"] as const;
  const ids = names.map((name, index) =>
    f.finalize(owner, name, { completedAt: at(index), files: [`src/${name}.ts`] }),
  );
  undoMigrationsAfter(f.db, version);
  const idOf = new Map(names.map((name, index) => [name as string, ids[index]!]));
  const nameOf = new Map(names.map((name, index) => [ids[index]!, name as string]));
  return { db: f.db, idOf: (name: string) => idOf.get(name)!, nameOf: (id: string) => nameOf.get(id)! };
}

type World = ReturnType<typeof olderDatabase>;

function put({ db, idOf }: World, id: string, from: string, to: string, columns: Record<string, string>): void {
  const row = { id, session_id: idOf(from), related_session_id: idOf(to), ...columns };
  const names = Object.keys(row);
  db.prepare(`INSERT INTO session_links (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`).run(
    ...Object.values(row),
  );
}

function upgrade(db: DatabaseSync): void {
  db.exec("BEGIN IMMEDIATE");
  applySchemaMigrations(db, { timeHashes: null });
  db.exec("COMMIT");
}

/** Each row in one line: id, direction, relation, source, creation, removal, decision; times as the day of 2026-01. */
function listed({ db, nameOf }: World): string[] {
  const day = (time: string | null) => (time === null ? "-" : time.slice(8, 23).replace("T00:00:00.000", ""));
  return (db.prepare("SELECT * FROM session_links ORDER BY id").all() as LinkRow[]).map((row) =>
    [
      row.id,
      `${nameOf(row.session_id)}>${nameOf(row.related_session_id)}`,
      row.relation,
      row.source,
      ...[row.created_at, row.removed_at ?? null, row.changed_at ?? null].map(day),
    ].join(" "),
  );
}

describe("migration 89: one link per pair", () => {
  it("settles the links of the last release, where a removed link has no row", () => {
    const world = olderDatabase(LAST_RELEASED_SCHEMA_VERSION);
    const web = { source: "web", created_at: at(4) };
    const agent = { source: "agent", created_at: at(9) };
    put(world, "1-web", "a", "b", { relation: "related", ...web });
    put(world, "1-agent-later", "b", "a", { relation: "continues", ...agent });
    put(world, "2-agent", "c", "d", { relation: "continues", ...agent });
    put(world, "2-agent-earlier", "d", "c", { relation: "related", source: "agent", created_at: at(5) });
    put(world, "3-web", "e", "f", { relation: "continues", ...web });
    put(world, "4-agent", "g", "h", { relation: "continues", ...agent });
    expect(listed(world)).toEqual([
      "1-agent-later b>a continues agent 10 - -",
      "1-web a>b related web 05 - -",
      "2-agent c>d continues agent 10 - -",
      "2-agent-earlier d>c related agent 06 - -",
      "3-web e>f continues web 05 - -",
      "4-agent g>h continues agent 10 - -",
    ]);

    upgrade(world.db);

    const settled = [
      "1-web a>b related web 05 - 05",
      // The one that says more stays, though a plain link was made earlier.
      "2-agent c>d continues agent 10 - -",
      "3-web e>f continues web 05 - 05",
      "4-agent g>h continues agent 10 - -",
    ];
    expect(listed(world)).toEqual(settled);
    const rows = world.db.prepare("SELECT * FROM session_links ORDER BY id").all();
    upgrade(world.db);
    world.db.exec("DROP INDEX idx_session_links_pair; DELETE FROM schema_migrations WHERE version = 89");
    upgrade(world.db);
    expect(world.db.prepare("SELECT * FROM session_links ORDER BY id").all()).toEqual(rows);
  });

  it("settles removed and turned links of a schema in between", () => {
    const world = olderDatabase(88);
    const web = { source: "web", created_at: at(1) };
    const agent = { source: "agent", created_at: at(1) };
    // Turned around on day 5: the row of the first direction was removed, and one of the other made without a decision time.
    put(world, "1-turned-from", "a", "b", { relation: "continues", ...agent, removed_at: at(5), changed_at: at(5) });
    put(world, "1-turned-to", "b", "a", { relation: "continues", source: "agent", created_at: at(5) });
    // Removed after the other direction was made: an import brought both.
    put(world, "2-removed", "c", "d", { relation: "continues", ...agent, removed_at: at(7), changed_at: at(7) });
    put(world, "2-older", "d", "c", { relation: "related", ...agent });
    put(world, "3-removed", "e", "f", { relation: "continues", ...agent, removed_at: at(3), changed_at: at(3) });
    put(world, "4-changed", "g", "h", { relation: "related", ...web, changed_at: at(6) });
    put(world, "4-automatic", "h", "g", { relation: "related", source: "agent", created_at: at(8) });

    upgrade(world.db);

    expect(listed(world)).toEqual([
      "1-turned-to b>a continues agent 06 - 06T00:00:00.001",
      "2-removed c>d continues agent 02 08 08",
      "3-removed e>f continues agent 02 04 04",
      "4-changed g>h related web 02 - 07",
    ]);
  });

  it("gives the same rows whatever order they are read in, and settled rows back as they are", () => {
    const link = (from: string, to: string, columns: Partial<LinkRow>): LinkRow => ({
      id: `${from}${to}`,
      session_id: from,
      related_session_id: to,
      relation: "related",
      source: "agent",
      created_at: at(1),
      removed_at: null,
      changed_at: null,
      ...columns,
    });
    const variants: ReadonlyArray<Partial<LinkRow>> = [
      {},
      { created_at: at(2) },
      { source: "web" },
      { relation: "continues", changed_at: at(3) },
      { removed_at: at(2), changed_at: at(2) },
      { removed_at: at(3), changed_at: at(3) },
    ];
    for (const one of variants) {
      for (const other of variants) {
        const rows = [link("a", "b", one), link("b", "a", other)];
        const settled = settleLinks(rows);
        expect(settled).toHaveLength(1);
        expect(settleLinks([...rows].reverse())).toEqual(settled);
        expect(settleLinks(settled)).toEqual(settled);
      }
    }
    expect(settleLinks([])).toEqual([]);
  });
});
