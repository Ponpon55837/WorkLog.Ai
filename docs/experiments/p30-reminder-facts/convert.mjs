// The conversion of a preference stored under the old formula, and the wrong ways to do it. A row is converted by its
// key against the state as it is, so it needs no list, no tracked project and no knowledge of when the row was written.
import { PREFIX, readReminder } from "./facts.mjs";
import { legacyRevision, pointerOf } from "./legacy.mjs";

export const ROWS = `SELECT id, kind, project_id AS projectId, source_id AS sourceId, source_revision AS sourceRevision, state,
  snoozed_until AS until FROM attention_preferences`;

/** Whether the reminder is suppressed under the new rule: undefined when there is no reminder. */
export function isHidden(db, key, now = Date.now()) {
  const reminder = readReminder(db, key);
  if (!reminder) return undefined;
  const row = db
    .prepare(`${ROWS} WHERE kind = ? AND project_id = ? AND source_id = ?`)
    .get(key.kind, key.projectId, key.sourceId);
  if (!row || row.sourceRevision !== reminder.revision) return false;
  return row.state === "hidden" || (row.state === "snoozed" && Date.parse(row.until) > now);
}

/** Rewrites each row `accepts` takes to the new fingerprint of the state as it is; returns how many. */
function convertWhere(db, accepts) {
  const write = db.prepare("UPDATE attention_preferences SET source_revision = ? WHERE id = ?");
  let converted = 0;
  for (const row of db.prepare(ROWS).all()) {
    if (row.state === "visible" || row.sourceRevision.startsWith(PREFIX) || !accepts(row)) continue;
    const reminder = readReminder(db, row);
    if (!reminder) continue;
    write.run(reminder.revision, row.id);
    converted += 1;
  }
  return converted;
}

const isCurrent = (db, row) => {
  const pointer = pointerOf(db, row);
  return pointer !== undefined && legacyRevision(pointer) === row.sourceRevision;
};

export const convert = ({ db }) => convertWhere(db, (row) => isCurrent(db, row));
export const WRONG_CONVERSIONS = {
  全部改寫: ({ db }) => convertWhere(db, () => true),
  全部作廢: () => 0,
  // What migration 57's carrier reads (`currentRevisions`): tracked projects and the newest 200 only.
  "只換清單上有的": ({ db, store }) =>
    convertWhere(
      db,
      ({ kind, projectId, sourceId, sourceRevision }) =>
        store.attention.currentRevisions(kind, projectId).get(sourceId) === sourceRevision,
    ),
};
