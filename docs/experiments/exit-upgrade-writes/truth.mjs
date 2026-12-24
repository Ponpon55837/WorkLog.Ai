// The invariants of a write to a row an older release stored, as pure predicates over what was observed. Each returns
// the breaches it finds, so an empty list is the proof. Nothing here opens a file, starts a process or reads the product.

const CONFLICT = /conflict|rejected|refused|not_found|skipped|unavailable|error/;

/** Whether an answer says that nothing was stored. */
export function saysRefused({ ok, value }) {
  if (!ok) return true;
  if (CONFLICT.test(value?.outcome ?? "")) return true;
  if (value?.outcome === "imported") return (value.imported.length ?? value.imported) === 0 && Object.keys(value.failures ?? {}).length > 0;
  if (value?.outcome === "outstanding_items_resolved")
    // REST lists the ids; the MCP receipt counts them.
    return (
      !value.duplicate &&
      (value.resolved ?? value.resolvedOutstandingItemIds.length) +
        (value.superseded ?? value.supersededOutstandingItemIds.length) ===
        0
    );
  return false;
}

/** The columns a correction that holds nothing new may move: when the row was last written, and its place in a walk. */
const TOUCHED = new Set(["updated_at", "change_seq", "data_revision"]);
/** Tables made from the records: rows waiting to be indexed again, and the index itself. */
const DERIVED = /^(search_|related_work)/;

/**
 * What an operation of a kind may do to the file:
 *   refuse  the answer refuses, and Δ = ∅ (derived tables and the revision included)
 *   replay  the answer accepts, and Δ = ∅
 *   touch   the answer accepts, and Δ holds only `updated_at` and the counters
 *   write   the answer accepts, and Δ ≠ ∅
 * `committed` is whether any other connection committed a change at all, which is stronger than two equal snapshots.
 */
export function kindBreaches({ expected, answer, changes, committed }) {
  const refused = saysRefused(answer);
  const breaches = [];
  if (refused !== (expected === "refuse")) breaches.push(`answered as ${refused ? "refused" : "taken"}`);
  if ((expected === "refuse" || expected === "replay") && (committed || changes.length > 0))
    breaches.push(
      `wrote ${changes.map(({ table, op }) => `${table}:${op}`).join(", ") || "a commit without a change"}`,
    );
  if (expected === "write" && !changes.some(({ table }) => table !== "change_revisions"))
    breaches.push("wrote nothing");
  if (expected === "touch")
    for (const { table, op, to } of changes)
      if (DERIVED.test(table)) continue;
      else if (op !== "changed" || Object.keys(to).some((column) => !TOUCHED.has(column)))
        breaches.push(`more than a touch: ${table} ${op} ${Object.keys(to ?? {}).join(", ")}`);
  return breaches;
}

/**
 * The verdict of a finalize under the key of a stored record, from the record alone (docs/mcp-tools.md):
 *   print equal → replay;  in progress → rewrite;  otherwise → differs (no print proves no replay)
 */
export function verdictOf({ print, inProgress, samePrint }) {
  if (print && samePrint) return "replay";
  return inProgress ? "rewrite" : "differs";
}
export const KIND_OF_VERDICT = { replay: "replay", rewrite: "write", differs: "refuse" };

/** An upgrade says nothing about requests it never saw: every row it found keeps an empty print. */
export const filledPrints = (sessions) =>
  sessions
    .filter(({ request_fingerprint: print }) => print !== null)
    .map(({ id }) => `a print was filled in for ${id}`);

/**
 * All or nothing, for a write whose k-th row fails, over every k up to the last row:
 *   k ≤ rows   the answer refuses and nothing was committed
 *   k > rows   the write is taken, and does what it does when nothing failed before it
 */
export function failedAttemptBreaches({ k, committed, answer }) {
  return [
    ...(committed ? [`the write that failed at row ${k} left a part behind`] : []),
    ...(saysRefused(answer) ? [] : [`the write that failed at row ${k} was answered as taken`]),
  ];
}
export function setDifference(left, right) {
  const rest = [...right];
  const only = [];
  for (const entry of left) {
    const at = rest.indexOf(entry);
    if (at < 0) only.push(entry);
    else rest.splice(at, 1);
  }
  return { left: only, right: rest };
}
export function retryBreaches(changes, control) {
  const { left, right } = setDifference(changes, control);
  return [
    ...left.map((entry) => `only after a failure: ${entry}`),
    ...right.map((entry) => `missing after a failure: ${entry}`),
  ];
}

/** Knowledge that replaces another: the replaced item is archived, and a chain has at most one active item. */
export function chainBreaches(knowledge) {
  const byId = new Map(knowledge.map((row) => [row.id, row]));
  const breaches = [];
  for (const row of knowledge) {
    if (row.supersedes_id === null) continue;
    const older = byId.get(row.supersedes_id);
    if (!older) breaches.push(`${row.id} replaces a row that is not there`);
    const seen = new Set([row.id]);
    for (let next = older; next && !seen.has(next.id); next = byId.get(next.supersedes_id)) {
      seen.add(next.id);
      if (row.status === "active" && next.status === "active")
        breaches.push(`${row.id} and ${next.id} are both active`);
    }
  }
  return breaches;
}

/** A preview promises counts; the import must report, and the file must show, the same ones. */
export function previewBreaches(preview, result, added) {
  const breaches = [];
  for (const part of ["additions", "updates", "skipped", "conflicts", "keptLocal", "renumbered", "replacedLocal"])
    if (JSON.stringify(preview[part]) !== JSON.stringify(result[part]))
      breaches.push(`${part}: preview ${JSON.stringify(preview[part])}, import ${JSON.stringify(result[part])}`);
  if (preview.writesData !== result.changed)
    breaches.push(`writesData ${preview.writesData}, changed ${result.changed}`);
  for (const [table, count] of Object.entries(added)) {
    const said = result.additions[table] ?? 0;
    if (said !== count) breaches.push(`${table}: ${said} additions were reported, ${count} rows were added`);
  }
  return breaches;
}

/**
 * How the server knows a row that was there before the upgrade, or that a file brought. `known` holds the ids of those
 * rows. The commit of a Session is vouched for exactly when `checkout` is not NULL, a work event when `origin` is
 * 'server'. No write may start to vouch for what it did not see itself:
 *   event     origin stays what the upgrade or the import gave it, never 'server'
 *   Session   checkout stays NULL; the one exception is a start record that a finalize rewrites or completes now, whose
 *             commit is then `head`, read by the server at this write, and not what the old row said
 */
export function originBreaches({ known, sessions, events, before, head, finalizing }) {
  const breaches = [];
  for (const { id, origin } of events)
    if (known.has(id) && origin === "server") breaches.push(`the event ${id} became a fact of the server`);
  for (const { id, checkout, commit_sha: commit } of sessions) {
    if (!known.has(id) || checkout === null || before?.get(id)?.checkout === checkout) continue;
    const observedNow = finalizing && commit === head && before?.get(id)?.inProgress;
    if (!observedNow) breaches.push(`the commit of ${id} became an observation (${checkout})`);
  }
  return breaches;
}
