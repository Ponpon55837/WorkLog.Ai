// adv-675 part 6: every call of a masking entry in packages/storage/src, by the class of operation it is.
// A call added, removed or moved to another entry fails here until it is classified.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const SRC = fileURLToPath(new URL("../../packages/storage/src/", import.meta.url));
// The entries, by class. new: the whole text is authorised. append/update: what the request selects (and, for an
// append, the text it sends). stored: a re-read or a copy of what is stored, nothing authorised.
const ENTRIES: Record<string, "new" | "append" | "update" | "stored"> = {
  redactText: "new",
  redactNewText: "new",
  redactValue: "new",
  redactNewValue: "new",
  redactFields: "new",
  redactStored: "new",
  redactNewDiagramSource: "new",
  redactAppendedText: "append",
  redactUpdatedText: "update",
  redactUpdatedValue: "update",
  redactStoredText: "stored",
  redactStoredList: "stored",
  redactStoredValue: "stored",
  redactJsonText: "stored",
  redactStoredCopy: "stored",
  redactStoredDiagramSource: "stored",
  redactArchitectureDiagramSource: "stored",
};
const DEFINING = new Set([
  "secret-redaction.ts",
  "secret-redaction-base.ts",
  "diagram-source-redaction.ts",
  "stored-json-shapes.ts",
]);

// file -> entry -> calls. "Wn" marks whole-field updates that still call a new-class entry: the card after this one.
const EXPECTED: Record<string, Record<string, number>> = {
  "agent-review-service.ts": { redactText: 1 }, // new: the verdict's reason
  // re-read (the cleanup), and the copies of a block a write hid (hideSessionCopies: the stretches it was given authorise)
  "database-redaction.ts": {
    redactStoredDiagramSource: 2,
    redactJsonText: 2,
    redactStoredText: 2,
    redactStoredList: 1,
  },
  "diagram-service.ts": { redactText: 2, redactNewDiagramSource: 1 }, // new: void reason, title and source of a new diagram
  "handoff-importer.ts": { redactText: 1 }, // new: the file read, masked before the cut
  "knowledge-candidates.ts": { redactFields: 1 }, // new
  "knowledge-page-service.ts": { redactStored: 1, redactText: 3 }, // Wn: a page version's title, question and sections
  "knowledge-service.ts": { redactStoredCopy: 2, redactFields: 3 }, // copy: audit before/after; new: create; Wn: update (2)
  "outstanding-cleanup-service.ts": { redactText: 1 }, // new: a proposal's reason
  "project-data-export.ts": { redactStoredText: 2, redactJsonText: 1 }, // re-read (export and import share redactRow)
  "report-presentation-service.ts": { redactFields: 1, redactStored: 1 }, // Wn: the presentation state is replaced whole
  "report-synthesis-service.ts": { redactFields: 1 }, // new: a synthesis result
  "session-record-service.ts": {
    redactAppendedText: 1, // append
    redactUpdatedText: 5,
    redactUpdatedValue: 6, // whole-field updates, and the prints of requests; the document with nothing selected (asSent)
    redactStoredText: 1,
    redactStoredValue: 2, // copies: previous values in answers, the title note
    redactNewText: 1,
    redactText: 3,
    redactValue: 1, // new: an appended print, void reasons; the old replay rule (2)
  },
  // hiddenBlocks: a block's text as its field is stored with nothing selected, to seek copies by; it is stored nowhere.
  "session-text-writes.ts": { redactUpdatedText: 1, redactUpdatedValue: 1 },
  "store.ts": {
    redactNewText: 2,
    redactNewValue: 2, // new record
    redactUpdatedText: 2,
    redactUpdatedValue: 2, // in-place finalize
    redactFields: 1,
    redactText: 5,
    redactValue: 1, // new: events, handoff, evidence, diagrams of the call
  },
};

it("classifies every masking call of the storage package", () => {
  const found: Record<string, Record<string, number>> = {};
  for (const file of readdirSync(SRC).filter((name) => name.endsWith(".ts") && !DEFINING.has(name))) {
    const text = readFileSync(join(SRC, file), "utf8").replace(/^import [\s\S]*?;$/gm, "");
    for (const name of Object.keys(ENTRIES)) {
      const calls = text.match(new RegExp(`(?<![\\w.])${name}\\(`, "g"))?.length ?? 0;
      if (calls > 0) (found[file] ??= {})[name] = calls;
    }
  }
  expect(found).toEqual(EXPECTED);
});
