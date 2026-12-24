// The import of the last round under this round's design, and what is counted around it for part C.
import { flag, unlikeReports } from "./lab.mjs";

const { PICKS, RULES: PAST, importFile: pastImport } = await import("../p40-import-flag/rule.mjs");
export { PICKS };
export const RULES = { ...PAST, answer: { flag: true, pending: true, answers: true }, "answer, silent": { flag: true, answers: true } };

const LIVE = `SELECT f.id FROM knowledge_feedback f LEFT JOIN sessions s ON s.id = f.session_id
  WHERE COALESCE(f.reversed_at, '') = '' AND (f.session_id IS NULL OR (s.id IS NOT NULL AND s.voided_at IS NULL)) AND f.kind <> 'contradicted'`;
/** Confirmations of the file that count there. Its Sessions are its own rows, so the file is read alone. */
function sentConfirmations({ bundle }) {
  const alive = new Set(bundle.tables.sessions.filter(({ voided_at: voided }) => !voided).map(({ id }) => id));
  return bundle.tables.knowledge_feedback.filter((row) => row.kind !== "contradicted" && !row.reversed_at && (!row.session_id || alive.has(row.session_id))).map(({ id }) => id);
}

export function importFile(machine, file, options = {}) {
  const run = () => flag.versionContent(() => pastImport(machine, file, options));
  if (options.dry) return run();
  const { db } = machine.store;
  const reversed = () => db.prepare("SELECT id FROM knowledge_feedback WHERE COALESCE(reversed_at, '') <> ''").all().map(({ id }) => id);
  const taken = new Set([...reversed(), ...file.bundle.tables.knowledge_feedback.filter((row) => row.reversed_at).map(({ id }) => id)]);
  const wanted = new Set([...db.prepare(LIVE).all().map(({ id }) => id), ...sentConfirmations(file)]);
  const outcome = run();
  // A report that counted on either side counts afterwards, unless one side withdrew it or its Session is void here.
  const here = new Map(db.prepare("SELECT f.id, COALESCE(f.reversed_at, '') <> '' AS reversed, f.session_id IS NOT NULL AND s.voided_at IS NOT NULL AS void FROM knowledge_feedback f LEFT JOIN sessions s ON s.id = f.session_id").all().map((row) => [row.id, row]));
  for (const id of wanted) {
    if (taken.has(id) || here.get(id)?.void) continue;
    flag.reports.valid += 1;
    if (!here.has(id) || here.get(id).reversed) flag.reports.lost += 1;
  }
  for (const id of taken) if (here.has(id) && !here.get(id).reversed) flag.reports.revived += 1;
  if (!flag.derives()) flag.reports.unlike += unlikeReports(db).length;
  return outcome;
}
