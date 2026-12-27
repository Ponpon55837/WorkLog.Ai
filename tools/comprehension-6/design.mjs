// Three designs of the receipt's `unresolved`, each the one before it and one change more, over the receipt the product
// writes today. Pure functions: design-proxy.mjs puts them before a subject, measure.mjs before the length limit.

/** In the order of how much each changes. */
export const DESIGNS = ["names", "tool", "next"];
const has = (design, change) => DESIGNS.indexOf(design) >= DESIGNS.indexOf(change);

const CODE = "not_saved";
const NEXT = "save_unresolved";
/** What each list of today is called in the request, and the tool that does now what its finalize could not. */
const LISTS = {
  resolved: { parameter: "resolvedOutstandingItemIds", tool: "work_resolve_outstanding_items" },
  superseded: { parameter: "supersededOutstandingItemIds", tool: "work_resolve_outstanding_items" },
  link: { parameter: "relatedSessionIds", tool: "work_link_sessions" },
  applied: { parameter: "appliedKnowledgeIds", tool: "work_update_session_metadata" },
  contradicted: { parameter: "contradictedKnowledgeIds", tool: "work_update_session_metadata" },
};

/** The parameter an entry came from and its place there: today's `link` counts parentSessionId before the others. */
function origin({ id, list, index }, { parentSessionId }) {
  if (list !== "link" || parentSessionId === undefined) return { list: LISTS[list].parameter, index };
  if (id === parentSessionId || index === 0) return { list: "parentSessionId" };
  return { list: LISTS.link.parameter, index: index === undefined ? undefined : index - 1 };
}

/** One entry of `unresolved` as the design writes it; `sent` is the finalize request. */
export function entryOf({ index: place, ...entry }, sent, design) {
  const open = entry.code === "open_now";
  const { list, index } = origin({ ...entry, index: place }, sent);
  return {
    ...entry,
    list,
    code: open ? CODE : entry.code,
    ...(index === undefined ? {} : { index }),
    ...(open && has(design, "tool") ? { tool: LISTS[entry.list].tool } : {}),
  };
}

/** The receipt with these entries, and with the `next` code when one of them can be done now. */
export function receiptWith(receipt, unresolved, design) {
  const { next = [], server, ...rest } = receipt;
  const told = has(design, "next") && unresolved.items?.some(({ tool }) => tool) ? [...next, NEXT] : next;
  return { ...rest, ...(told.length > 0 ? { next: told } : {}), server, unresolved };
}

export function redesigned(receipt, sent, design) {
  if (!receipt?.unresolved) return receipt;
  const { items, ...counted } = receipt.unresolved;
  const entries = items?.map((entry) => entryOf(entry, sent, design));
  return receiptWith(receipt, { ...(entries ? { items: entries } : {}), ...counted }, design);
}

/** The finalize contract in the words of the design. Every replacement must be there to make. */
export function contractOf(text, design) {
  const changes = [
    [
      "(index: place in your list; link: parentSessionId, then relatedSessionIds)",
      "(list: your parameter; index: place in it)",
    ],
    ["\nresolved, superseded:\n", "\nresolvedOutstandingItemIds, supersededOutstandingItemIds:\n"],
    ["\nlink:\n", "\nparentSessionId, relatedSessionIds:\n"],
    ["\napplied, contradicted:\n", "\nappliedKnowledgeIds, contradictedKnowledgeIds:\n"],
    ...(has(design, "tool")
      ? [
          [
            "`unresolved`: ids you sent, still not done,",
            "`unresolved`: ids you sent, still not done (tool: does it now),",
          ],
        ]
      : []),
    ...(has(design, "next")
      ? [
          [
            "\nReceipt `counts`",
            `\n- ${NEXT}: call the \`tool\` of each \`unresolved\` entry that has one\nReceipt \`counts\``,
          ],
        ]
      : []),
  ];
  return changes
    .reduce((told, [from, to]) => {
      if (!told.includes(from)) throw new Error(`the contract does not say: ${from}`);
      return told.replace(from, to);
    }, text)
    .replaceAll("open_now", CODE);
}
