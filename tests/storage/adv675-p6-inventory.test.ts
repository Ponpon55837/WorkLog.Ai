// adv-675 part 6: every call of a masking entry in packages/storage/src, by the class of operation it is.
// A call added, removed or moved to another entry fails here until it is classified.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { notIn, pathsUnder } from "../helpers/listed-files.js";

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
  redactStoredValue: "stored",
  redactJsonText: "stored",
  redactStoredCopy: "stored",
  redactStoredDiagramSource: "stored",
  ruledItems: "stored",
  redactArchitectureDiagramSource: "stored",
  redactStoredColumn: "stored",
  redactCallerName: "new",
  redactChangedFilesProvenance: "new",
  redactStoredChangedFilesProvenance: "stored",
  redactChangedFilesProvenanceJson: "stored",
};
const DEFINING = new Set(["secret-redaction.ts", "diagram-source-redaction.ts", "stored-json-shapes.ts"]);

// file -> entry -> calls. "Wn" marks whole-field updates that still call a new-class entry: the card after this one.
const EXPECTED: Record<string, Record<string, number>> = {
  "agent-read-audit-service.ts": { redactCallerName: 1 }, // new
  // new: the verdict's reason, and the results that repeat the ids it sent; copy: page titles kept with the request
  "agent-review-service.ts": { redactText: 1, redactStored: 1, redactStoredCopy: 1 },
  // re-read (the cleanup), and the copies of a block a write hid (hideSessionCopies: the stretches it was given authorise)
  "database-redaction.ts": { redactStoredColumn: 1, redactStoredDiagramSource: 1 },
  // new: void reason, title and source of a new diagram and of one a rewritten start record replaces
  "diagram-service.ts": { redactText: 2, redactNewDiagramSource: 1 },
  // new: the print of a finalize request, its text masked as the write stores it (nothing of it is stored or returned)
  "finalize-fingerprint.ts": {
    redactFields: 1,
    redactNewDiagramSource: 1,
    redactText: 2,
    redactCallerName: 1,
    redactChangedFilesProvenance: 1,
  },
  "handoff-importer.ts": { redactText: 1 }, // new: the file read, masked before the cut
  "knowledge-candidates.ts": { redactFields: 1 }, // new
  "knowledge-page-service.ts": { redactStored: 1, redactText: 5 }, // Wn: a page version's title, question and sections; what a request sends, masked as the page is before the two are compared
  // copy: audit before/after; re-read: a creation record compared with a request sent again; new: create, and the
  // reason of a verdict a general tool gives (2); Wn: update (2)
  "knowledge-service.ts": { redactStoredCopy: 3, redactFields: 3, redactText: 2 },
  "outstanding-cleanup-service.ts": { redactText: 1 }, // new: a proposal's reason
  // re-read: a Session's rows as today's rules read them, by their list or, of a file, those no place explains together
  "outstanding-item-membership.ts": { redactJsonText: 1 },
  // re-read: redactStoredColumn picks one of the other three by column; export and import call it through redactRow
  "project-data-export.ts": {
    redactStoredColumn: 1,
    redactStoredText: 1,
    redactJsonText: 1,
    redactChangedFilesProvenanceJson: 1,
  },
  // copies: the value an import replaced, into its note; the stretches its Session's text shows no more authorise the
  // rest, in the notes and in a section compared with them
  "project-data-overwritten.ts": { redactStoredValue: 1, redactStoredText: 1, redactJsonText: 2 },
  "replaced-text.ts": { redactStoredValue: 1 }, // copy: the text a write replaced, into its note
  "report-presentation-service.ts": { redactFields: 1, redactStored: 1 }, // Wn: the presentation state is replaced whole
  "report-synthesis-service.ts": { redactFields: 1 }, // new: a synthesis result
  "session-text-writes.ts": { ruledItems: 1 }, // the content rules alone: a hidden block as its copies hold it
  "session-record-service.ts": {
    redactAppendedText: 1, // append
    redactUpdatedText: 6, // one of them of a text with nothing selected, only compared (unhidden)
    redactUpdatedValue: 6, // whole-field updates, and the prints of requests; the document with nothing selected (asSent)
    redactStoredText: 1,
    redactStoredValue: 3, // copies: previous values in answers, the title note
    redactNewText: 1,
    redactText: 3,
    redactValue: 1, // new: an appended print, void reasons; the old replay rule (2)
    redactChangedFilesProvenance: 1, // new: what the request sends
    redactStoredChangedFilesProvenance: 1, // copy: merged with what is stored
  },
  "store.ts": {
    redactNewText: 2,
    redactNewValue: 2, // new record
    redactUpdatedText: 2,
    redactUpdatedValue: 2, // in-place finalize
    redactFields: 1,
    redactText: 5, // one of them masks an evidence summary, the one sent and the stored one it is compared with
    redactValue: 1, // new: events, handoff, evidence, diagrams of the call
    redactCallerName: 2, // new
    redactChangedFilesProvenance: 1, // new: what the request sends
    redactStoredChangedFilesProvenance: 1, // copy: normalized from what was masked above
  },
  "void-impact.ts": { redactText: 1 }, // re-read: the title of a citing report, masked as its presentation shows it
};

it("classifies every masking call of the storage package", () => {
  const found: Record<string, Record<string, number>> = {};
  for (const file of pathsUnder(SRC).filter((name) => name.endsWith(".ts") && !DEFINING.has(name))) {
    const text = readFileSync(join(SRC, file), "utf8").replace(/^import [\s\S]*?;$/gm, "");
    for (const name of Object.keys(ENTRIES)) {
      const calls = text.match(new RegExp(`(?<![\\w.]|function )${name}\\(`, "g"))?.length ?? 0;
      if (calls > 0) (found[file] ??= {})[name] = calls;
    }
  }
  expect(found).toEqual(EXPECTED);
});

// An entry missing from ENTRIES would be invisible to the count above.
it("lists every exported masking function as an entry", () => {
  const holders = [...DEFINING, "project-data-export.ts"];
  expect(notIn(holders, pathsUnder(SRC))).toEqual([]);
  const exported = holders
    .flatMap((name) => [...readFileSync(join(SRC, name), "utf8").matchAll(/^export function (redact\w+)/gm)])
    .map((match) => match[1]!);
  // redactRow masks a whole row and calls redactStoredColumn; redactableFields only lists columns.
  const callers = new Set(["redactRow", "redactableFields"]);
  expect(exported.filter((name) => !(name in ENTRIES) && !callers.has(name))).toEqual([]);
});
