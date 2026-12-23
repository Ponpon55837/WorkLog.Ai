import { describe, expect, it } from "vitest";
import type { ProjectDataTable, StoredJsonShape } from "../../packages/core/src/index.js";
import {
  databaseBackupFileNameSchema,
  insightQuestionsSchema,
  reportPresentationStateSchema,
  storedAgentReviewPagesSchema,
  storedAgentReviewResultsSchema,
  storedKnowledgePageSectionsSchema,
  storedKnowledgeReviewSchema,
  storedKnowledgeSnapshotSchema,
  storedReportBlocksSchema,
  storedShapeOf,
  verificationSchema,
  workSummaryInputSectionsSchema,
} from "../../packages/schema/src/index.js";
import { REDACTED_TEXT_FIELDS } from "../../packages/storage/src/database-redaction.js";
import { redactArchitectureDiagramSource } from "../../packages/storage/src/diagram-source-redaction.js";
import { REDACTABLE_FIELDS, redactRow } from "../../packages/storage/src/project-data-export.js";
import {
  redactJsonText,
  redactStoredValue,
  redactValue,
  type StoredShape,
} from "../../packages/storage/src/secret-redaction.js";
import {
  redactChangedFilesProvenance,
  redactChangedFilesProvenanceJson,
  redactStoredChangedFilesProvenance,
  STORED_JSON_SHAPES,
  storedShape,
} from "../../packages/storage/src/stored-json-shapes.js";
import { SECRET_FAMILIES, xorshift, type Random } from "./fixtures/redaction-differential.js";
import { STORED_DOCUMENTS, textSlots } from "./fixtures/stored-documents.js";

// Fictional data only; credential-shaped text is joined at runtime.
const j = (...parts: string[]) => parts.join("");
const BEGIN = j("-----BEGIN", " PRIVATE KEY-----");
const END = j("-----END", " PRIVATE KEY-----");

/** The schema each stored JSON column holds; `null` for a column whose strings are all text. */
const COLUMN_SCHEMAS: Readonly<Record<string, Parameters<typeof storedShapeOf>[0] | null>> = {
  "sessions.work_summary_json": null,
  "sessions.verification_json": verificationSchema,
  "knowledge_pages.sections_json": storedKnowledgePageSectionsSchema,
  "knowledge_page_versions.sections_json": storedKnowledgePageSectionsSchema,
  "work_events.details_json": null,
  "session_verification_updates.previous_json": verificationSchema,
  "session_verification_updates.resulting_json": verificationSchema,
  "session_work_summary_updates.work_summary_json": null,
  "session_work_summary_updates.previous_work_summary_json": null,
  "session_work_summary_updates.resulting_work_summary_json": null,
  "knowledge.tags_json": null,
  "knowledge.references_json": null,
  "knowledge.applies_to_json": null,
  "knowledge.review_json": storedKnowledgeReviewSchema,
  "knowledge_audit.before_json": storedKnowledgeSnapshotSchema,
  "knowledge_audit.after_json": storedKnowledgeSnapshotSchema,
  "knowledge_audit.changed_fields_json": null,
  "knowledge_candidates.tags_json": null,
  "knowledge_candidates.references_json": null,
  "knowledge_candidates.applies_to_json": null,
  "agent_review_requests.completion_pages_json": storedAgentReviewPagesSchema,
  "agent_review_submissions.results_json": storedAgentReviewResultsSchema,
  "report_presentations.state_json": reportPresentationStateSchema,
  ...Object.fromEntries(
    ["themes", "highlights", "verification", "comparison", "risks", "decisions", "next_steps"].map((section) => [
      `report_summaries.${section}_json`,
      storedReportBlocksSchema,
    ]),
  ),
};

/** How many name positions each schema has; a change here means a name was added, or silently lost. */
const NAME_COUNTS = new Map<unknown, number>([
  [verificationSchema, 1],
  [storedReportBlocksSchema, 1],
  [storedAgentReviewPagesSchema, 1],
  [storedAgentReviewResultsSchema, 3],
  [reportPresentationStateSchema, 3],
  [storedKnowledgePageSectionsSchema, 3],
  [storedKnowledgeReviewSchema, 3],
  [storedKnowledgeSnapshotSchema, 18],
]);

function jsonColumns(fields: Partial<Record<string, readonly string[]>>): string[] {
  return Object.entries(fields).flatMap(([table, columns]) =>
    (columns ?? []).filter((column) => column.endsWith("_json")).map((column) => `${table}.${column}`),
  );
}

function nameCount(shape: StoredJsonShape | undefined): number {
  if (!shape) return 0;
  return (
    (shape.names ? 1 : 0) +
    nameCount(shape.item) +
    Object.values(shape.props ?? {}).reduce((total, child) => total + nameCount(child), 0)
  );
}

/** Every name a document holds, by path, as its shape finds it. */
function namesIn(value: unknown, shape: StoredShape | undefined, path = "$", found = new Map<string, string>()) {
  if (!shape) return found;
  if (typeof value === "string") {
    if (shape.names?.(value)) found.set(path, value);
  } else if (Array.isArray(value)) {
    value.forEach((item, index) => namesIn(item, shape.item, `${path}[${index}]`, found));
  } else if (value && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) namesIn(child, shape.props?.get(key), `${path}.${key}`, found);
  }
  return found;
}

describe("stored JSON shapes", () => {
  it("lists every masked JSON column, and only those, on export, import and db:redact", () => {
    const listed = Object.entries(STORED_JSON_SHAPES).flatMap(([table, columns]) =>
      Object.keys(columns ?? {}).map((column) => `${table}.${column}`),
    );
    // Provenance keeps each path, which no shape can express, so it has a masking function of its own.
    const shaped = jsonColumns(REDACTABLE_FIELDS).filter((field) => field !== "sessions.changed_files_provenance_json");
    expect(listed.sort()).toEqual(shaped.sort());
    expect(jsonColumns(REDACTED_TEXT_FIELDS).sort()).toEqual(jsonColumns(REDACTABLE_FIELDS).sort());
    expect(Object.keys(COLUMN_SCHEMAS).sort()).toEqual(listed.sort());
    expect(() => storedShape("sessions", "title_json")).toThrow("No stored shape");
  });

  it("holds, for every column, exactly the names its zod schema declares", () => {
    for (const [field, schema] of Object.entries(COLUMN_SCHEMAS)) {
      const [table, column] = field.split(".") as [ProjectDataTable, string];
      const listed = STORED_JSON_SHAPES[table]![column];
      if (schema === null) {
        expect(listed, field).toBeNull();
        continue;
      }
      expect(listed, field).toEqual(storedShapeOf(schema));
      expect(nameCount(listed ?? undefined), field).toBe(NAME_COUNTS.get(schema));
    }
  });

  it("reads names from enums, literals, ISO times and registered strings, and text from everything else", () => {
    // A refined object is still an object; optional, nullable and strict wrappers are looked through.
    expect(storedShapeOf(verificationSchema)).toEqual({
      props: { status: { names: { oneOf: ["passed", "failed", "in_progress", "not_run"] } } },
    });
    expect(storedShapeOf(storedKnowledgeReviewSchema)).toEqual({
      props: {
        reason: { names: { oneOf: ["contradicted"] } },
        sessionId: { names: { maxLength: 200 } },
        at: { names: { format: "datetime" } },
      },
    });
    expect(storedShapeOf(storedKnowledgePageSectionsSchema)?.item?.props?.sourcedThrough).toEqual({
      names: { format: "datetime" },
    });
    // A union, a record, a pattern and a plain string are text, even with an enum inside.
    expect(storedShapeOf(workSummaryInputSectionsSchema)).toBeUndefined();
    expect(storedShapeOf(insightQuestionsSchema)).toBeUndefined();
    expect(storedShapeOf(databaseBackupFileNameSchema)).toBeUndefined();
  });

  it("accepts as a name every value its zod schema accepts, and nothing else of that kind", () => {
    const time = storedKnowledgeReviewSchema.shape.at;
    const times = [
      "2026-12-05T01:02:03Z",
      "2026-12-05T01:02:03.456Z",
      "2026-12-05T01:02:03+08:00",
      "2026-12-05T01:02Z",
    ];
    const names = storedShape("knowledge", "review_json")!.props!;
    for (const value of [...times, "2026-12-05", "yesterday", `ghp_${"A".repeat(36)}`]) {
      if (time.safeParse(value).success) expect(names.get("at")!.names!(value), value).toBe(true);
      else if (!/^[0-9TZ:.+-]+$/.test(value)) expect(names.get("at")!.names!(value), value).toBe(false);
    }
    const reference = names.get("sessionId")!.names!;
    for (const value of ["session-1", " padded ", "", " ", "x".repeat(200), "x".repeat(201)]) {
      expect(reference(value), JSON.stringify(value)).toBe(
        storedKnowledgeReviewSchema.shape.sessionId.safeParse(value).success,
      );
    }
    const status = storedShape("sessions", "verification_json")!.props!.get("status")!.names!;
    for (const value of ["passed", "failed", "in_progress", "not_run", "PASSED", "unknown"]) {
      expect(status(value), value).toBe(verificationSchema.safeParse({ status: value }).success);
    }
  });
});

describe("masking with stored shapes", () => {
  const verificationShape = storedShape("sessions", "verification_json");

  it("leaves a name a range only passes over, and masks one the range starts, ends or lies in", () => {
    const value = { summary: `opens ${BEGIN}`, status: "passed", gaps: [`${END} closes`] };
    expect(redactValue(value, verificationShape).value).toEqual({
      summary: "opens [REDACTED:private_key]",
      status: "passed",
      gaps: ["[REDACTED:private_key] closes"],
    });
    // Without a shape the status is text, as for any other string.
    expect(redactValue(value).value).toEqual({
      summary: "opens [REDACTED:private_key]",
      status: "[REDACTED:private_key]",
      gaps: ["[REDACTED:private_key] closes"],
    });
    // A value that is not one its schema accepts is text, so it cannot hide a piece of a secret.
    const base64 = "MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7VJTUt9Us8cKj";
    expect(redactValue({ summary: BEGIN, status: base64, gaps: [END] }, verificationShape).value).toEqual({
      summary: "[REDACTED:private_key]",
      status: "[REDACTED:private_key]",
      gaps: ["[REDACTED:private_key]"],
    });
    const sections = storedShape("knowledge_pages", "sections_json");
    const token = `gh${""}p_${"A".repeat(36)}`;
    expect(
      redactValue(
        [
          { heading: `Rotate ${token}`, content: "c", sourceSessionIds: ["s1"] },
          { heading: `Keys ${BEGIN}`, content: "c", sourceSessionIds: ["s1"] },
          { heading: "Last", content: `${END} done`, sourceSessionIds: ["s1"] },
        ],
        sections,
      ).value,
    ).toEqual([
      { heading: "Rotate [REDACTED:github_token]", content: "c", sourceSessionIds: ["s1"] },
      { heading: "Keys [REDACTED:private_key]", content: "[REDACTED:private_key]", sourceSessionIds: ["s1"] },
      { heading: "Last", content: "[REDACTED:private_key] done", sourceSessionIds: ["s1"] },
    ]);
  });

  it("keeps a section heading that holds only the middle of a secret split around it, as 1.7.28 writing did", () => {
    const sections = storedShape("knowledge_pages", "sections_json");
    const value = [
      { heading: "Start", content: `${BEGIN}\nMIIEvQIBADAN`, sourceSessionIds: ["s1"] },
      { heading: "BgkqhkiG9w0BAQEFAASCBKcw", content: "ggSjAgEAAoIBAQC7", sourceSessionIds: ["s1"] },
      { heading: "End", content: END, sourceSessionIds: ["s1"] },
    ];
    expect(redactValue(value, sections).value).toEqual([
      { heading: "Start", content: "[REDACTED:private_key]", sourceSessionIds: ["s1"] },
      { heading: "BgkqhkiG9w0BAQEFAASCBKcw", content: "[REDACTED:private_key]", sourceSessionIds: ["s1"] },
      { heading: "End", content: "[REDACTED:private_key]", sourceSessionIds: ["s1"] },
    ]);
  });

  it("masks the same way on write, export, import and db:redact for every column with names", () => {
    for (const [name, document] of Object.entries(STORED_DOCUMENTS)) {
      const random = xorshift(3);
      const value = document.make(
        random,
        textSlots(random, [`a ${BEGIN}`, "b", `${END} c`], () => "plain"),
      );
      const json = JSON.stringify(value);
      const shape = storedShape(document.table, document.column);
      const written = redactValue(value, shape);
      const exported = redactJsonText(json, shape);
      expect(exported.value, name).toBe(JSON.stringify(written.value));
      expect(exported.redactions, name).toEqual(written.redactions);
      const row = redactRow(document.table, { id: "x", [document.column]: json }, redactArchitectureDiagramSource);
      expect(row.row[document.column], name).toBe(exported.value);
    }
  });
});

describe("structural round trip of every column with names", () => {
  const filler = (random: Random) => () =>
    ["notes", "ran tests", "說明", "user@example.com", "http://localhost:5173", "token=", "a=b"][
      Math.floor(random() * 7)
    ]!;
  /** What text positions get: unpaired private-key lines, split connection strings, repeated prefixes, split secrets. */
  const pieces = (random: Random): string[] => {
    const choice = random();
    if (choice < 0.2) return [`see ${BEGIN}`, "middle", `${END} ok`];
    if (choice < 0.3) return [BEGIN];
    if (choice < 0.4) return [`trailing ${END}`];
    if (choice < 0.5) return [j("post", "gres://admin:", "Pw9xYz8w"), "@db.internal/app"];
    if (choice < 0.6) return [`log ${j("-AI", "za").repeat(40)} done`];
    const families = Object.values(SECRET_FAMILIES);
    const secret = families[Math.floor(random() * families.length)]!(random).text;
    const cut = 1 + Math.floor(random() * (secret.length - 1));
    return random() < 0.5 ? [secret] : [secret.slice(0, cut), secret.slice(cut)];
  };

  it("keeps every name, stays valid under its schema, and writes what export makes", () => {
    let valid = 0;
    let checked = 0;
    for (const seed of [1, 2]) {
      const random = xorshift(seed);
      for (const [name, document] of Object.entries(STORED_DOCUMENTS)) {
        const shape = storedShape(document.table, document.column);
        for (let copy = 0; copy < 300; copy += 1) {
          const value = document.make(random, textSlots(random, pieces(random), filler(random)));
          const json = JSON.stringify(value);
          const label = `${name} seed ${seed}: ${json}`;
          const written = redactValue(value, shape);
          checked += 1;
          // Every name is a clean value here, so none may change.
          const before = namesIn(value, shape);
          const after = new Map([...before.keys()].map((path) => [path, namesIn(written.value, shape).get(path)]));
          expect(after, label).toEqual(before);
          const input = document.schema.safeParse(value);
          if (input.success) {
            valid += 1;
            const output = document.schema.safeParse(written.value);
            const issues = output.success ? [] : output.error!.issues.filter((issue) => issue.code !== "too_big");
            expect(issues, label).toEqual([]);
          }
          const exported = redactJsonText(json, shape);
          // Export re-reads stored text, where a private tag is text (#675): it makes what the re-read of the value
          // makes, which is what the write makes of every value without a tag. What was written, export leaves as it is.
          const reread = redactStoredValue(value, shape);
          expect(exported.value, label).toBe(JSON.stringify(reread.value));
          if (!/<private>/i.test(json)) expect(JSON.stringify(written.value), label).toBe(exported.value);
          const writtenJson = JSON.stringify(written.value);
          expect(redactJsonText(writtenJson, shape).value, label).toBe(writtenJson);
          expect(redactJsonText(exported.value, shape).value, label).toBe(exported.value);
          const row = redactRow(document.table, { id: "x", [document.column]: json }, redactArchitectureDiagramSource);
          expect(row.row[document.column], label).toBe(exported.value);
        }
      }
    }
    expect(checked).toBe(2 * 300 * Object.keys(STORED_DOCUMENTS).length);
    expect(valid).toBeGreaterThan(checked * 0.9);
  });
});

describe("masking changed-file provenance", () => {
  const token = j("gh", "p_", "Q".repeat(36));
  const document = [
    { path: `src/${token}.ts`, sources: ["agent"], references: [`run ${token}`, j("<priv", "ate>x</priv", "ate>")] },
    { path: "b.ts", sources: ["git", "agent"] },
  ];

  it("masks the references and keeps paths and sources", () => {
    const masked = redactChangedFilesProvenance(document);
    expect(masked.redactions.total).toBe(2);
    expect(masked.value.map(({ path, sources }) => ({ path, sources }))).toEqual(
      document.map(({ path, sources }) => ({ path, sources })),
    );
    expect(JSON.stringify(masked.value[0]!.references)).not.toContain(token);
    const again = redactChangedFilesProvenance(masked.value);
    expect(again.value).toBe(masked.value);
    expect(again.redactions.total).toBe(0);
  });

  it("masks stored text as it masks the value, and returns a clean document byte for byte", () => {
    const text = JSON.stringify(document);
    // A read of stored text authorises no private block; the explicit cleanup hides what the write would have.
    expect(redactChangedFilesProvenanceJson(text).value).toBe(
      JSON.stringify(redactStoredChangedFilesProvenance(document).value),
    );
    expect(redactChangedFilesProvenanceJson(text).redactions.byKind.private_block).toBeUndefined();
    expect(redactChangedFilesProvenanceJson(text, true).value).toBe(
      JSON.stringify(redactChangedFilesProvenance(document).value),
    );
    const clean = '[{"sources":["agent"],"path":"a.ts","references":["git diff"]}]';
    expect(redactChangedFilesProvenanceJson(clean).value).toBe(clean);
  });

  it.each([
    ["a range that crosses into another entry's references", ["redis://cache:6379"], ["@x/y"]],
    ["a block that opens in one entry and ends in another", [`opens ${BEGIN}`], [`${END} closes`]],
  ])("keeps every source with %s", (_case, first, second) => {
    const spanning = [
      { path: "a.ts", sources: ["agent"], references: first },
      { path: "b.ts", sources: ["git"], references: second },
    ];
    const masked = redactChangedFilesProvenance(spanning).value;
    expect(masked.map((entry) => entry.sources)).toEqual([["agent"], ["git"]]);
    expect(redactChangedFilesProvenance(masked).value).toEqual(masked);
  });

  it.each([
    (value: string) => JSON.stringify(`x ${value}`),
    (value: string) => JSON.stringify({ a: value }),
    (value: string) => JSON.stringify([[value]]),
    (value: string) => JSON.stringify([{ path: 1, note: value }]),
    (value: string) => JSON.stringify([{ path: "p", references: value }]),
    (value: string) => `not json ${value}`,
    (value: string) => `[{"path":"p","references":["${value}"],"references":["ok"]}]`,
  ])("leaves no credential in a document of another shape %#", (write) => {
    const masked = redactChangedFilesProvenanceJson(write(token));
    expect(masked.value).not.toContain(token);
    expect(masked.redactions.total).toBeGreaterThan(0);
  });
});
