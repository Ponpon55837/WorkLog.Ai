import { copier, SPAN_MS, START_MS, templateRow } from "./synthetic-scale.mjs";

/**
 * The control group: Sessions of the largest project that are the same at every size, spread over the whole span, so
 * with h hits a question reads h rows of its answer in any file, and what grows is only the history around them:
 *
 *   hits(question, size) = hits(question)        for every size
 *
 * No other row of a synthetic file holds these words or this path.
 */
export const TARGETS = {
  rareWord: { word: "quillfeather", sessions: 1 },
  gapsWord: { word: "marshlantern", sessions: 1 },
  fixedWord: { word: "copperheron", sessions: 200 },
};
export const TARGET_PATH = "src/target/fixed.ts";

/**
 * Writes them as the last rows of the file (`extra` of `generateScaleDatabase`).
 * @param {import("./synthetic-scale.mjs").Copy} copy
 */
export function plantTargets({ database, projects, writes, storedSeparator }) {
  const template = templateRow(
    database,
    "SELECT * FROM sessions WHERE project_id = ? ORDER BY completed_at LIMIT 1",
    projects[0].id,
  );
  const revision = database.prepare("SELECT max(receipt_revision) AS n FROM sessions").get();
  const addSession = copier(database, "sessions", template);
  let receiptRevision = Number(revision?.n);
  for (const [name, { word, sessions }] of Object.entries(TARGETS)) {
    for (let index = 0; index < sessions; index += 1) {
      const at = new Date(START_MS + Math.floor((SPAN_MS * (index + 1)) / (sessions + 1))).toISOString();
      const inGaps = name === "gapsWord";
      const path = (name === "fixedWord" ? TARGET_PATH : `src/target/${name}.ts`).replaceAll("/", storedSeparator);
      addSession({
        id: `target-${name}-${index}`,
        idempotency_key: `target-${name}-${index}`,
        title: inGaps ? `Target session ${index}` : `Target session ${index} ${word}`,
        summary: "A Session every size of the file holds.",
        completed_at: at,
        created_at: at,
        updated_at: at,
        content_updated_at: at,
        receipt_revision: ++receiptRevision,
        changed_files_json: JSON.stringify([path]),
        changed_files_provenance_json: JSON.stringify([{ path, sources: ["agent"] }]),
        verification_json: JSON.stringify({ status: "passed", ...(inGaps ? { gaps: [`${word} not tried`] } : {}) }),
      });
      writes.written();
    }
  }
}
