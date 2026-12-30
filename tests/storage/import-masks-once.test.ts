import { resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { redactArchitectureDiagramSource } from "../../packages/storage/src/diagram-source-redaction.js";
import { REDACTABLE_FIELDS, redactRow } from "../../packages/storage/src/project-data-export.js";
import { importedForm } from "../../packages/storage/src/project-data-stored-lists.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { IMPORT_PATHS, importThrough } from "../helpers/import-paths.js";
import { glueFragments, randomJsonValue, seededRandom } from "./fixtures/redaction-fragments.js";
import { UNSETTLED } from "./fixtures/unsettled-redaction.js";

// #675 part 9. Until #675 redaction could change its own output, so an import redacted a row until nothing changed,
// at most 8 times, and refused a row that had not settled (#659 mcp-a rounds 6 and 7; this file replaces
// import-unsettled-refusal.test.ts, which made redaction never settle to reach that refusal). Masking is now a fixed
// point for every text, so the loop, its limit and the refusal are gone. What is checked instead is the condition the
// loop's own comment set for deleting it, and that a text needing hundreds of passes is imported, not refused.
const ROOT = resolve("/wi-fixture/import-masks-once");
const stores: WorkIntelligenceStore[] = [];
type Table = keyof typeof REDACTABLE_FIELDS;

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

function open(): { store: WorkIntelligenceStore; db: DatabaseSync } {
  const store = new WorkIntelligenceStore(":memory:");
  stores.push(store);
  return { store, db: (store as unknown as { db: DatabaseSync }).db };
}

describe("an import masks each row once (#675 part 9)", () => {
  it("masking a masked row returns the same row and counts nothing, for every table and field", () => {
    const random = seededRandom(6759);
    // Token prefixes that need a pass per marker, a marker inside a URL, and a block: what the old loop was for.
    const hard = [
      "AIza-".repeat(120),
      `x://u:${"-xoxb-".repeat(60)}@h.example`,
      ...UNSETTLED.map((entries) => entries.join(" ")),
    ];
    let rows = 0;
    for (const [table, fields] of Object.entries(REDACTABLE_FIELDS) as Array<[Table, readonly string[]]>) {
      for (let sample = 0; sample < 120; sample += 1) {
        const row: Record<string, string> = { id: `row-${sample}` };
        if (table === "session_diagrams") row.kind = sample % 2 === 0 ? "architecture" : "flow";
        for (const field of fields) {
          const text = sample < hard.length ? hard[sample]! : glueFragments(random, 4);
          if (table === "session_diagrams" && field === "source" && row.kind === "architecture") {
            // A diagram is masked string by string; a label holds at most 200 characters, a description 1,000.
            row[field] = JSON.stringify({
              version: 1,
              nodes: [
                // A blank label is no valid diagram.
                {
                  id: "a",
                  label: text.trim() ? text.slice(0, 200) : "A",
                  description: glueFragments(random, 4).slice(0, 1_000),
                },
                { id: "b", label: "B" },
              ],
              edges: [{ id: "e", from: "a", to: "b" }],
            });
            continue;
          }
          row[field] = field.endsWith("_json")
            ? JSON.stringify(
                sample % 3 === 0 ? [text, glueFragments(random, 2)] : { note: text, more: randomJsonValue(random) },
              )
            : text;
        }
        const stored = importedForm(table, row);
        const again = redactRow(table, stored.row, redactArchitectureDiagramSource);
        expect(again.row, `${table} ${JSON.stringify(row)}`).toBe(stored.row);
        expect(again.redactions.total, `${table} ${JSON.stringify(row)}`).toBe(0);
        expect(importedForm(table, stored.row).row, table).toBe(stored.row);
        rows += 1;
      }
    }
    expect(rows).toBe(Object.keys(REDACTABLE_FIELDS).length * 120);
  });

  it("imports a text that needs hundreds of passes, on both paths, and it exports and imports again as stored", () => {
    const origin = open();
    const project = origin.store.addProject("Synthetic passes", ROOT);
    origin.store.updateProject(project.id, { status: "tracked" });
    const recorded = origin.store.recordKnowledge(
      {
        projectRoot: ROOT,
        idempotencyKey: "knowledge",
        kind: "gotcha",
        title: "Synthetic rule",
        body: "Synthetic.",
        appliesTo: ["src/a.ts"],
      },
      "agent",
    );
    if (recorded.outcome !== "knowledge_recorded") throw new Error("Expected Knowledge.");
    const bundle = origin.store.exportProjectData({ projectIds: [project.id] });
    const changed = structuredClone(bundle);
    // 400 prefixes of a Google API key: each marker ends the candidate on its left, so the text settles one marker
    // at a time. Its fixed point is 20 markers in a row.
    (changed.tables.knowledge[0] as Record<string, unknown>).body = `Note ${"AIza-".repeat(400)} end`;
    const fixed = `Note ${"[REDACTED:google_api_key]".repeat(20)} end`;

    for (const path of IMPORT_PATHS) {
      const first = open();
      importThrough(path, first.store, changed);
      const body = () => (first.db.prepare("SELECT body FROM knowledge").get() as { body: string }).body;
      expect(body(), path).toBe(fixed);
      const exported = first.store.exportProjectData({ projectIds: [project.id] });
      expect((exported.tables.knowledge[0] as Record<string, unknown>).body, path).toBe(fixed);
      const second = open();
      importThrough(path, second.store, exported);
      expect((second.db.prepare("SELECT body FROM knowledge").get() as { body: string }).body, path).toBe(fixed);
      // The same file again changes nothing: the stored row is what the file's row becomes.
      const revision = first.store.getChangeToken().dataRevision;
      importThrough(path, first.store, exported);
      expect(first.store.getChangeToken().dataRevision, path).toBe(revision);
      expect(body(), path).toBe(fixed);
    }
  });
});
