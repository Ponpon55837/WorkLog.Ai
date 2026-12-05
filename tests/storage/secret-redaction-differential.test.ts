import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { redactDatabase } from "../../packages/storage/src/database-redaction.js";
import { redactArchitectureDiagramSource } from "../../packages/storage/src/diagram-source-redaction.js";
import { redactRow } from "../../packages/storage/src/project-data-export.js";
import { redactJsonText, redactText, redactValue } from "../../packages/storage/src/secret-redaction.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import {
  DOCUMENT_SHAPES,
  SECRET_FAMILIES,
  decodedDocument,
  leaksBody,
  sentenceAround,
  xorshift,
} from "./fixtures/redaction-differential.js";
import * as released from "./fixtures/secret-redaction-1.7.28.js";

// Whatever 1.7.28 masked, this release must mask too, on every path: write, export, import, the written value once it
// is exported, a text field, and db:redact. Fictional secrets only, built at runtime.
//
// Two kinds of difference are not counted as leaks, and the leak check does not see them: 1.7.28 sometimes swallowed
// a whole field, so text next to a secret disappeared with it; and a SendGrid key or a JWT immediately followed by
// `-xoxb-…` or `-GOCSPX-…` is read as the later token first (see the 1.7.29 release notes). Neither happens in this
// corpus. The same corpus runs to 60,000 documents per seed outside the suite.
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
    for (const seed of SEEDS) {
      for (const sample of corpus(seed)) {
        checked += 1;
        const hides = (text: string) => !leaksBody(decodedDocument(text), sample.body);
        const compare = (path: string, before: string, after: string) => {
          if (hides(before) && !hides(after)) leaks.push(`${path} ${sample.label}: ${sample.json}`);
        };
        const oldWritten = JSON.stringify(released.redactValue(sample.value).value);
        const newWritten = JSON.stringify(redactValue(sample.value).value);
        const oldExported = released.redactJsonText(sample.json).value;
        compare("write", oldWritten, newWritten);
        compare("export", oldExported, redactJsonText(sample.json).value);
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
  });

  it("db:redact stores what export would write, for every family and shape", () => {
    const root = mkdtempSync(join(tmpdir(), "wi-redaction-differential-"));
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
          expect(row.summary, sample.label).toBe(redactText(sample.text).value);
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
