import { rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { redactDatabase } from "../../packages/storage/src/database-redaction.js";
import { redactArchitectureDiagramSource } from "../../packages/storage/src/diagram-source-redaction.js";
import { redactRow } from "../../packages/storage/src/project-data-export.js";
import {
  redactJsonText,
  redactStoredText,
  redactText,
  redactValue,
} from "../../packages/storage/src/secret-redaction.js";
import { storedShape } from "../../packages/storage/src/stored-json-shapes.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import {
  DOCUMENT_SHAPES,
  SECRET_FAMILIES,
  TOKEN_SEPARATORS,
  decodedDocument,
  leaksBody,
  sentenceAround,
  xorshift,
} from "./fixtures/redaction-differential.js";
import * as released from "./fixtures/secret-redaction-1.7.28.js";
import { STORED_DOCUMENTS, textSlots } from "./fixtures/stored-documents.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

// Whatever 1.7.28 masked, this release must mask too, on every path: write, export, import, the written value once it
// is exported, a text field, and db:redact. Fictional secrets only, built at runtime.
//
// One kind of difference is not counted as a leak, and the leak check does not see it: 1.7.28 sometimes deleted a
// whole field or object, so text no detector recognised disappeared with it. That does not happen in this corpus. The
// same corpus runs to 60,000 documents per seed outside the suite.
//
// #675: a private block is hidden by the write that brings it, where that write may hide blocks. A re-read of stored
// text (export, import, db:redact, the upgrade of a written value) reads tags as text: it hides what the content rules
// find and makes no block marker. So on a re-read path the measure is what 1.7.28 hid of the same text with its tags
// read as text (`tagsAsText`), and the write paths keep the measure of 1.7.28 as it was.
const TAGGED = /<private>/i;
const BLOCK_MARKER = "[REDACTED:private_block]";
/** The same text, its private tags no longer tags (same length), so 1.7.28 reads them as the re-read does. */
const tagsAsText = (text: string) => text.replace(/<(\/?)privat(e)>/gi, "<$1privat_>");
const SEEDS = [1, 2, 3, 11];
const PER_PAIR = 4;

interface Case {
  label: string;
  json: string;
  value: unknown;
  text: string;
  body: string;
}

function corpus(seed: number): Case[] {
  const random = xorshift(seed);
  const cases: Case[] = [];
  for (const [family, make] of Object.entries(SECRET_FAMILIES)) {
    for (const [shape, lay] of Object.entries(DOCUMENT_SHAPES)) {
      for (let copy = 0; copy < PER_PAIR; copy += 1) {
        const secret = make(random);
        const value = lay(secret, random);
        const json = JSON.stringify(value);
        cases.push({
          label: `seed ${seed} ${family}/${shape}`,
          json,
          value: JSON.parse(json),
          text: sentenceAround(secret, random),
          body: secret.body,
        });
      }
    }
  }
  return cases;
}

describe("redaction against the released 1.7.28 engine", () => {
  it("leaks nothing 1.7.28 masked, on write, export, import, write then export, and text fields", () => {
    const leaks: string[] = [];
    let checked = 0;
    let blocksReread = 0;
    for (const seed of SEEDS) {
      for (const sample of corpus(seed)) {
        checked += 1;
        const hides = (text: string) => !leaksBody(decodedDocument(text), sample.body);
        const compare = (path: string, before: string, after: string) => {
          if (hides(before) && !hides(after)) leaks.push(`${path} ${sample.label}: ${sample.json}`);
        };
        const oldWritten = JSON.stringify(released.redactValue(sample.value).value);
        const newWritten = JSON.stringify(redactValue(sample.value).value);
        const oldExported = released.redactJsonText(tagsAsText(sample.json)).value;
        const exported = redactJsonText(sample.json).value;
        if (TAGGED.test(sample.json)) {
          blocksReread += 1;
          expect(exported, sample.label).not.toContain(BLOCK_MARKER);
        }
        compare("write", oldWritten, newWritten);
        compare("export", oldExported, exported);
        compare(
          "import",
          oldExported,
          String(
            redactRow("work_events", { id: "e", details_json: sample.json }, redactArchitectureDiagramSource).row
              .details_json,
          ),
        );
        compare("write+export", released.redactJsonText(oldWritten).value, redactJsonText(newWritten).value);
        const oldText = released.redactText(sample.text).value;
        const newText = redactText(sample.text).value;
        if (!leaksBody(oldText, sample.body) && leaksBody(newText, sample.body)) leaks.push(`text ${sample.label}`);
      }
    }
    expect(checked).toBe(
      SEEDS.length * PER_PAIR * Object.keys(SECRET_FAMILIES).length * Object.keys(DOCUMENT_SHAPES).length,
    );
    expect(leaks).toEqual([]);
    expect(blocksReread).toBeGreaterThan(SEEDS.length * PER_PAIR);
  });

  it("masks two tokens written back to back as 1.7.28 did, for every pair of families and every separator", () => {
    const random = xorshift(5);
    const families = Object.values(SECRET_FAMILIES);
    const visible = (text: string, bodies: readonly string[]) => {
      const windows = new Set<string>();
      for (const body of bodies) {
        for (let index = 0; index + 8 <= body.length; index += 4) {
          const window = body.slice(index, index + 8);
          if (text.includes(window)) windows.add(window);
        }
      }
      return windows;
    };
    const leaks: string[] = [];
    let checked = 0;
    for (const first of families) {
      for (const second of families) {
        for (const separator of TOKEN_SEPARATORS) {
          const a = first(random);
          const b = second(random);
          const text = `${a.text}${separator}${b.text}`;
          const bodies = [a.body, b.body];
          const json = JSON.stringify({ v: text });
          const compare = (path: string, before: string, after: string) => {
            const hidden = visible(before, bodies);
            for (const window of visible(after, bodies)) {
              if (!hidden.has(window)) return leaks.push(`${path}: ${JSON.stringify(text)}`);
            }
          };
          checked += 1;
          compare("text", released.redactText(text).value, redactText(text).value);
          compare(
            "export",
            decodedDocument(released.redactJsonText(tagsAsText(json)).value),
            decodedDocument(redactJsonText(json).value),
          );
          compare(
            "write",
            decodedDocument(JSON.stringify(released.redactValue({ v: text }).value)),
            decodedDocument(JSON.stringify(redactValue({ v: text }).value)),
          );
          compare(
            "write+export",
            decodedDocument(released.redactJsonText(JSON.stringify(released.redactValue({ v: text }).value)).value),
            decodedDocument(redactJsonText(JSON.stringify(redactValue({ v: text }).value)).value),
          );
        }
      }
    }
    expect(checked).toBe(families.length ** 2 * TOKEN_SEPARATORS.length);
    expect(leaks).toEqual([]);
  });

  it("leaks nothing 1.7.28 masked in a document with names, on every path, with the column's shape", () => {
    const leaks: string[] = [];
    let checked = 0;
    for (const seed of SEEDS) {
      const random = xorshift(seed);
      for (const [family, make] of Object.entries(SECRET_FAMILIES)) {
        for (const [name, document] of Object.entries(STORED_DOCUMENTS)) {
          const shape = storedShape(document.table, document.column);
          for (let copy = 0; copy < 3; copy += 1) {
            const secret = make(random);
            // Whole in one text position, or cut into pieces dealt to the next ones.
            const parts = copy === 0 ? [secret.text] : secret.text.split(/(?<=\n)|(?<=^.{12})/s).slice(0, 4);
            const filler = () =>
              ["notes", "ran tests", "說明", "token=", "user@example.com"][Math.floor(random() * 5)]!;
            const value = document.make(random, textSlots(random, parts, filler));
            const json = JSON.stringify(value);
            const label = `seed ${seed} ${family}/${name}: ${json}`;
            const hides = (text: string) => !leaksBody(decodedDocument(text), secret.body);
            const compare = (path: string, before: string, after: string) => {
              if (hides(before) && !hides(after)) leaks.push(`${path} ${label}`);
            };
            checked += 1;
            const oldWritten = JSON.stringify(released.redactValue(value).value);
            const newWritten = JSON.stringify(redactValue(value, shape).value);
            const oldExported = released.redactJsonText(tagsAsText(json)).value;
            compare("write", oldWritten, newWritten);
            compare("export", oldExported, redactJsonText(json, shape).value);
            compare(
              "import",
              oldExported,
              String(
                redactRow(document.table, { id: "x", [document.column]: json }, redactArchitectureDiagramSource).row[
                  document.column
                ],
              ),
            );
            compare("write+export", released.redactJsonText(oldWritten).value, redactJsonText(newWritten, shape).value);
            compare("upgrade", released.redactJsonText(oldWritten).value, redactJsonText(oldWritten, shape).value);
          }
        }
      }
    }
    expect(checked).toBe(SEEDS.length * 3 * Object.keys(SECRET_FAMILIES).length * Object.keys(STORED_DOCUMENTS).length);
    expect(leaks).toEqual([]);
  });

  it("db:redact stores what export would write, for every family and shape", () => {
    const root = makeTemporaryDirectory("wi-redaction-differential-");
    try {
      const databasePath = join(root, "differential.sqlite");
      const store = new WorkIntelligenceStore(databasePath);
      const project = store.addProject("Differential", root);
      store.updateProject(project.id, { status: "tracked" });
      const finalized = store.finalizeSession({
        projectRoot: root,
        idempotencyKey: "differential",
        title: "Synthetic",
        summary: "Synthetic.",
        completedAt: "2026-03-01T00:00:00.000Z",
      });
      if (finalized.outcome !== "finalized") throw new Error("Expected a finalized Session.");
      store.close();
      const cases = corpus(7).filter((_, index) => index % PER_PAIR === 0);
      const seed = new DatabaseSync(databasePath);
      const insert = seed.prepare(
        "INSERT INTO work_events (id, session_id, type, summary, details_json, occurred_at) VALUES (?, ?, 'note', ?, ?, ?)",
      );
      cases.forEach((sample, index) =>
        insert.run(`event-${index}`, finalized.session.id, sample.text, sample.json, "2026-03-01T00:00:00.000Z"),
      );
      seed.close();
      redactDatabase({ databasePath, apply: true, backup: { directory: join(root, "backups") } });
      const read = new DatabaseSync(databasePath, { readOnly: true });
      try {
        const stored = read.prepare("SELECT summary, details_json FROM work_events WHERE id = ?");
        cases.forEach((sample, index) => {
          const row = stored.get(`event-${index}`) as { summary: string; details_json: string };
          expect(row.details_json, sample.label).toBe(redactJsonText(sample.json).value);
          // db:redact re-reads: the same as export makes of the text, and for a block not what a write makes of it.
          expect(row.summary, sample.label).toBe(redactStoredText(sample.text).value);
          if (sample.label.includes(" priv/")) {
            expect(row.summary, sample.label).toMatch(TAGGED);
            expect(redactText(sample.text).value, sample.label).not.toMatch(TAGGED);
          }
        });
      } finally {
        read.close();
      }
      expect(redactDatabase({ databasePath }).redactions.total).toBe(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
