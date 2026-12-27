// How long a receipt of each design is and how many ids it names, when every id of the five lists was left out:
// `measure.mjs <tree> [ids per list]`. The product's own fill rule, checked against the receipt the product writes.
import assert from "node:assert/strict";
import console from "node:console";
import process from "node:process";
import { join, resolve } from "node:path";
import { DESIGNS, entryOf, receiptWith } from "./design.mjs";

const tree = resolve(process.argv[2]);
const each = Number(process.argv[3] ?? 20);
const { FINALIZE_RECEIPT_BOUNDS, FINALIZE_RECEIPT_BUDGET, toFinalizeReceipt } = await import(
  join(tree, "apps/mcp/dist/finalize-receipt.js")
);

const KINDS = ["resolved", "superseded", "link", "applied", "contradicted"];
const uuid = (kind, index) => `0000000${kind}-0000-4000-8000-${String(index).padStart(12, "0")}`;
const ids = KINDS.map((_, kind) => Array.from({ length: each }, (_unused, index) => uuid(kind, index)));
const [resolvedOutstandingItemIds, supersededOutstandingItemIds, links, appliedKnowledgeIds, contradictedKnowledgeIds] =
  ids;
const [parentSessionId, ...relatedSessionIds] = links;
const at = "2026-12-01T00:00:00.000Z";
const request = {
  parentSessionId,
  relatedSessionIds,
  resolvedOutstandingItemIds,
  supersededOutstandingItemIds,
  appliedKnowledgeIds,
  contradictedKnowledgeIds,
  startedAt: at,
};

function resultOf(codes) {
  const reasons = (kind) => ids[kind].map((id) => ({ id, list: KINDS[kind], code: codes[kind] }));
  return {
    outcome: "finalized",
    duplicate: true,
    position: "main",
    session: {
      id: uuid(9, 0),
      startedAt: at,
      completedAt: at,
      updatedAt: at,
      executionStatus: "completed",
      changedFiles: ["a", "b", "c"],
      verification: { status: "passed" },
      checkout: "main",
      commitSha: "a".repeat(40),
    },
    outstandingItemWarnings: {
      unresolvedIds: ids[0],
      unsupersededIds: ids[1],
      reasons: [...reasons(0), ...reasons(1)],
    },
    referenceWarnings: [2, 3, 4].flatMap(reasons),
  };
}

const length = (value) => JSON.stringify(value).length;
/** The widest frame of a list: `,"unresolved":{"items":[],"omitted":N,"partial":true}` (`fill` of the product). */
const FRAME = length("unresolved") + 2 + `{"items":[],}`.length;
const LIST_BOUND = length({ omitted: Number.MAX_SAFE_INTEGER, partial: true });

/** The longest prefix that fits, as the product fills its first list. */
function filled(receipt, entries, design) {
  const write = (items) => {
    const unresolved = { items, ...(items.length < entries.length ? { omitted: entries.length - items.length } : {}) };
    return design ? receiptWith(receipt, unresolved, design) : { ...receipt, unresolved };
  };
  const fixed = length({ ...write([entries[0]]), unresolved: undefined });
  let room = FINALIZE_RECEIPT_BUDGET - FINALIZE_RECEIPT_BOUNDS.structuredExtra - fixed - FRAME - LIST_BOUND;
  const fits = entries.findIndex((entry) => (room -= length(entry) + 1) < 0);
  return write(entries.slice(0, fits < 0 ? entries.length : fits));
}

const OPEN = KINDS.map(() => "open_now");
const MISSING = ["not_found", "not_found", "related_not_found", "not_found", "not_found"];
for (const [name, codes] of Object.entries({ "can be done now": OPEN, "not found": MISSING })) {
  const today = toFinalizeReceipt(request, resultOf(codes));
  const { unresolved, ...rest } = today;
  const entries = Array.from({ length: each }, (_, index) =>
    KINDS.map((list, kind) => ({
      ...(codes[kind] === "open_now" ? { id: ids[kind][index] } : {}),
      list,
      code: codes[kind],
      ...(codes[kind] === "open_now" ? {} : { index }),
    })),
  ).flat();
  assert.deepEqual(filled(rest, entries), today, "the rule here is the product's");
  const report = (design, receipt) =>
    console.log(`${name} | ${design} | ${length(receipt)} | ${receipt.unresolved.items.length} of ${entries.length}`);
  report("today", { ...rest, unresolved });
  for (const design of DESIGNS)
    report(
      design,
      filled(
        rest,
        entries.map((entry) => entryOf(entry, request, design)),
        design,
      ),
    );
}
