// adv-675 part 6: every call of a masking entry in packages/storage/src, by the class of operation it is.
// A call added, removed or moved to another entry fails here until it is classified.
import { readdirSync, readFileSync } from "node:fs";
import { join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const SRC = fileURLToPath(new URL("../../packages/storage/src/", import.meta.url));
// Every file of the package, subfolders included, by its path relative to SRC.
const SOURCES = readdirSync(SRC, { recursive: true, encoding: "utf8" }).map((path) => path.split(sep).join("/"));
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
  "diagram-service.ts": { redactText: 3, redactNewDiagramSource: 2 },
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
  "knowledge-page-service.ts": { redactStored: 1, redactText: 4 }, // Wn: a page version's title, question and sections
  // copy: audit before/after; re-read: a creation record compared with a request sent again; new: create; Wn: update (2)
  "knowledge-service.ts": { redactStoredCopy: 3, redactFields: 3 },
  "outstanding-cleanup-service.ts": { redactText: 1 }, // new: a proposal's reason
  // re-read: a Session's rows as today's rules read them, by their list or, of a file, those no place explains together
  "outstanding-item-membership.ts": { redactJsonText: 1 },
  // re-read: each Session's stored list, masked before the item rows that precede it in the file are written
  "project-data-export-stream.ts": { redactStoredColumn: 1 },
  // re-read: redactStoredColumn picks one of the other three by column; export and import call it through redactRow
  "project-data-export.ts": {
    redactStoredColumn: 1,
    redactStoredText: 1,
    redactJsonText: 1,
    redactChangedFilesProvenanceJson: 1,
  },
  "report-presentation-service.ts": { redactFields: 1, redactStored: 1 }, // Wn: the presentation state is replaced whole
  "report-synthesis-service.ts": { redactFields: 1 }, // new: a synthesis result
  "session-text-writes.ts": { ruledItems: 1 }, // the content rules alone: a hidden block as its copies hold it
  "session-record-service.ts": {
    redactAppendedText: 1, // append
    redactUpdatedText: 5,
    redactUpdatedValue: 6, // whole-field updates, and the prints of requests; the document with nothing selected (asSent)
    redactStoredText: 1,
    redactStoredValue: 2, // copies: previous values in answers, the title note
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
    redactText: 6, // one of them re-read: stored evidence compared with a request sent again
    redactValue: 1, // new: events, handoff, evidence, diagrams of the call
    redactCallerName: 2, // new
    redactChangedFilesProvenance: 1, // new: what the request sends
    redactStoredChangedFilesProvenance: 1, // copy: normalized from what was masked above
  },
};

it("classifies every masking call of the storage package", () => {
  const found: Record<string, Record<string, number>> = {};
  for (const file of SOURCES.filter((name) => name.endsWith(".ts") && !DEFINING.has(name))) {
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
  const named = [...DEFINING, "project-data-export.ts"];
  // A name that matches no file would silently drop that file from the check.
  expect(named.filter((name) => !SOURCES.includes(name))).toEqual([]);
  const exported = named
    .flatMap((name) => [...readFileSync(join(SRC, name), "utf8").matchAll(/^export function (redact\w+)/gm)])
    .map((match) => match[1]!);
  // redactRow masks a whole row and calls redactStoredColumn; redactableFields only lists columns.
  const callers = new Set(["redactRow", "redactableFields"]);
  expect(exported.filter((name) => !(name in ENTRIES) && !callers.has(name))).toEqual([]);
});

// A defining file is left out of the count: it must still hold a call the count would otherwise have to classify.
it("leaves out of the count only files that exist and call an entry", () => {
  const needless = [...DEFINING].filter((file) => {
    if (!SOURCES.includes(file)) return true;
    const text = readFileSync(join(SRC, file), "utf8").replace(/^import [\s\S]*?;$/gm, "");
    return !Object.keys(ENTRIES).some((name) => new RegExp(`(?<![\\w.]|function )${name}\\(`).test(text));
  });
  expect(needless).toEqual([]);
});
