// The two rules under study, as the patches state them. `drive.mjs` compares them with the patched product.

/** #567. Marks of one block: known notices ∩ the block's sources, each source once, in the block's order. */
export const marksOf = (notices, block) => {
  const known = new Map(notices.filter((n) => n.reason !== "unknown").map((n) => [n.id, n.reason]));
  return [...new Set(block)].flatMap((id) => (known.has(id) ? [{ id, reason: known.get(id) }] : []));
};
/** Said once for the whole report: a block without a mark is not one without changes. */
export const unmarkedUnknown = (notices, complete = true) => !complete || notices.some((n) => n.reason === "unknown");
/** What the report-level notice counts: each source once, however many blocks cite it. */
export const reportCount = (notices) => new Set(notices.map((n) => n.id)).size;
/** What a reader may conclude about a block from the marks and the sentence. */
export const readBlock = (notices, block, complete = true) =>
  marksOf(notices, block).length ? "review" : unmarkedUnknown(notices, complete) ? "cannot-confirm" : "unchanged";

/** #579. Partially verified, for a stored verification (its JSON text or null). */
export const partial = (json) => {
  let v;
  try {
    v = JSON.parse(json);
  } catch {
    return false;
  }
  return v?.status === "passed" && Array.isArray(v.gaps) && v.gaps.length > 0;
};
/** The one condition: the number is the size of this set, the list is its pages. */
export const selected = (session, { project, start, end }) =>
  session.tracked &&
  !session.voided &&
  session.completedAt >= start &&
  session.completedAt < end &&
  (project === undefined || session.project === project) &&
  partial(session.verification);
