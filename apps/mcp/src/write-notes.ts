import type { KeptUnlisted, SessionSideEffects } from "@work-intelligence/core";
import {
  COUNT,
  ID,
  MAX_COUNT,
  boundOf,
  count,
  listOf,
  oneOf,
  within,
  type Leaf,
  type Receipt,
  type Shape,
} from "./receipt-shape.js";

/**
 * What a write changed beside what it was asked, where that depends on what the Session held: the Agent cannot know it
 * before the call, so the receipt says it in a sentence. In the order they are told.
 */
const READ_IT =
  "Its history keeps it: read it (work_get_session, work_get_knowledge_history), put back what still holds, tell the user.";
const SET_AGAIN = "Tell the user: only they can set it again, in the Web UI.";
type Kept = NonNullable<KeptUnlisted["keptUnlisted"]>;
/** What stays although it was left off a list nobody could read: a half that counts none is left out. */
function keptSaid({ items, decisions }: Kept): string {
  const pending = `the ${items} ${items === 1 ? "item you left off nextSteps is not closed, it is" : "items you left off nextSteps are not closed, they are"} still pending`;
  const listed = `the ${decisions} ${decisions === 1 ? "decision you left off is" : "decisions you left off are"} not deleted`;
  const said = [...(items > 0 ? [pending] : []), ...(decisions > 0 ? [listed] : [])].join("; ");
  const next =
    "Still to do: put it back in nextSteps. Done: resolvedOutstandingItemIds. Not needed: ask the user to close it in the Web UI.";
  return `Tell the user: ${said}.${items > 0 ? ` ${next}` : ""}`;
}
const NOTES = {
  text_replaced: `This write replaced text in these fields that may be the user's. ${READ_IT}`,
  convention_withdrawn: `This write withdrew the user's project convention on this Knowledge. ${SET_AGAIN}`,
  convention_stays_withdrawn: `The user's project convention on this Knowledge stays withdrawn: taking the contradiction back does not restore it. ${SET_AGAIN}`,
  closed_items_stay:
    "Other items closed by or because of this Session stay closed (outstandingItems.closed). Tell the user: only they can reopen them, in the Web UI.",
  voided:
    "This Session is voided: what you wrote is stored, but no list shows it. Tell the user; do not restore it unless they ask.",
  held_by_user:
    "Items off nextSteps are still pending: the user added them or opened them again. Do not say they are closed. One the user added that is no longer needed: work_resolve_outstanding_items (supersededOutstandingItemIds). One this Session closed and the user opened again: leave it to the user.",
  held_for_review:
    "Items you left off nextSteps are still pending: a cleanup request holds them. Do not say they are closed.",
  list_was_unreadable: keptSaid,
  handoff_masked_whole:
    "handoffContent was long and repeated what looks like credentials, so all of it is stored masked and cannot be read. Tell the user; put what the next Session needs in the work summary (work_update_session_work_summary).",
  page_text_stays:
    "The page was here already, so the title or question you sent (notChanged) was not applied. Ask the user to change it in the Web UI.",
  earlier_version_text:
    "The version before yours may hold text the user wrote, which yours lacks. Tell the user: it stays with that version, in the Web UI.",
} as const;
type NoteCode = keyof typeof NOTES;
const WIDEST_KEPT: Kept = { items: MAX_COUNT, decisions: MAX_COUNT };
/** The sentence of a note, with the numbers of this write where it has any. */
const sentenceOf = (code: NoteCode, kept: Kept = WIDEST_KEPT): string => {
  const text = NOTES[code];
  return typeof text === "string" ? text : text({ items: count(kept.items), decisions: count(kept.decisions) });
};
const NOTE_CODES = Object.keys(NOTES) as NoteCode[];
/** The notes of a write to a Session's record; the others are of voiding one, of its handoff, of a Knowledge page and of a report. */
const OTHER_NOTES: readonly NoteCode[] = [
  "closed_items_stay",
  "handoff_masked_whole",
  "page_text_stays",
  "earlier_version_text",
];
const RECORD_NOTES = NOTE_CODES.filter((code) => !OTHER_NOTES.includes(code));

/** The contract's half of the notes: what every one of these writes does, and where it says what this one did. */
export const NOTES_CONTRACT = " `notes`: what it also changed; do what each says.";
export const WRITE_NOTES_CONTRACT = `${NOTES_CONTRACT} \`replaced\`: fields whose text may be the user's.`;

/** Every text field a write to a Session can replace (`ReplacedText.field`). */
const REPLACED_FIELDS = [
  "title",
  "summary",
  "workSummary.outcomes",
  "workSummary.scope",
  "workSummary.decisions",
  "workSummary.verification",
  "workSummary.nextSteps",
  "verification",
] as const;

/** The same of a Knowledge item. */
const KNOWLEDGE_FIELDS = ["kind", "title", "body", "tags", "references", "appliesTo"] as const;

export const REPLACED_ITEM = {
  field: oneOf(...REPLACED_FIELDS),
} as const satisfies Shape;
/** A note names at most this many Knowledge items and counts the rest. */
const NAMED_KNOWLEDGE = 3;
export const NOTE_ITEM = {
  code: oneOf(...NOTE_CODES),
  say: oneOf(...NOTE_CODES.map((code) => sentenceOf(code))),
  knowledgeIds: listOf(ID, NAMED_KNOWLEDGE),
  more: COUNT,
} as const satisfies Shape;

interface NoteDetails {
  knowledgeIds?: readonly string[];
  kept?: Kept;
}

const noteOf = (code: NoteCode, { knowledgeIds = [], kept }: NoteDetails = {}) => {
  const named = knowledgeIds.flatMap((id) => within(id, ID) ?? []).slice(0, NAMED_KNOWLEDGE);
  const more = count(knowledgeIds.length - named.length);
  return {
    code,
    say: sentenceOf(code, kept),
    ...(named.length > 0 ? { knowledgeIds: named } : {}),
    ...(more > 0 ? { more } : {}),
  };
};

/** What a write did beside its request: the results' own fields, and what only some of them have. */
type Told = SessionSideEffects &
  KeptUnlisted & {
    /** How many items it left pending off the list. */
    held?: number;
    /** How many of them a cleanup request holds. */
    heldForReview?: number;
    /** How many items of other Sessions stay as the Session it voided closed them. */
    closedStay?: number;
    /** Whether a Session it wrote to is voided. */
    voided?: boolean;
    /** Whether its handoff is stored masked from end to end. */
    handoffMaskedWhole?: boolean;
    /** The words of a Knowledge page it was sent and did not apply. */
    notChanged?: readonly unknown[];
    /** Whether the report it took the place of holds words of the user. */
    replacesManualText?: boolean;
  };

export const replacedItems = ({ replaced = [] }: Told) => replaced.map(({ field }) => ({ field }));

export function notesOf(told: Told) {
  const {
    replaced = [],
    held = 0,
    heldForReview = 0,
    conventionsWithdrawn = [],
    conventionsStillWithdrawn = [],
    closedStay = 0,
    voided = false,
    handoffMaskedWhole = false,
    notChanged = [],
    replacesManualText = false,
    keptUnlisted,
  } = told;
  const holds: Record<NoteCode, boolean> = {
    text_replaced: replaced.length > 0,
    convention_withdrawn: conventionsWithdrawn.length > 0,
    convention_stays_withdrawn: conventionsStillWithdrawn.length > 0,
    closed_items_stay: closedStay > 0,
    voided,
    held_by_user: held > heldForReview,
    held_for_review: heldForReview > 0,
    list_was_unreadable: keptUnlisted !== undefined,
    handoff_masked_whole: handoffMaskedWhole,
    page_text_stays: notChanged.length > 0,
    earlier_version_text: replacesManualText,
  };
  const details: Partial<Record<NoteCode, NoteDetails>> = {
    convention_withdrawn: { knowledgeIds: conventionsWithdrawn },
    convention_stays_withdrawn: { knowledgeIds: conventionsStillWithdrawn },
    list_was_unreadable: { kept: keptUnlisted },
  };
  return NOTE_CODES.filter((code) => holds[code]).map((code) => noteOf(code, details[code]));
}

const widthOf = (items: readonly number[]): Leaf => ({ width: 1 + items.reduce((sum, item) => sum + item + 1, 0) });
const NAMES_KNOWLEDGE: readonly NoteCode[] = ["convention_withdrawn", "convention_stays_withdrawn"];
/** What one note can hold: only a note about Knowledge names any. */
const noteShape = (code: NoteCode): Shape => {
  const said = { code: oneOf(code), say: oneOf(sentenceOf(code)) };
  const { knowledgeIds, more } = NOTE_ITEM;
  return NAMES_KNOWLEDGE.includes(code) ? { ...said, knowledgeIds, more } : said;
};
/** The notes in a receipt without the finalize limit: each of `codes` at most once. */
export const notesLeaf = (codes: readonly NoteCode[]) => ({
  items: widthOf(codes.map((code) => boundOf(noteShape(code)))),
});
const replacedLeaf = (fields: readonly string[]) => ({
  items: widthOf(fields.map((field) => boundOf({ field: oneOf(field) }))),
});
/** The two lists in a receipt without the finalize limit: whole, each field and each note at most once. */
export const WRITE_NOTES = {
  replaced: replacedLeaf(REPLACED_FIELDS),
  notes: notesLeaf(RECORD_NOTES),
} as const satisfies Shape;
export const KNOWLEDGE_WRITE_NOTES = {
  replaced: replacedLeaf(KNOWLEDGE_FIELDS),
  notes: notesLeaf(["text_replaced"]),
} as const satisfies Shape;

export function putNotes(receipt: Pick<Receipt<{ notes: { items: Leaf } }>, "put">, told: Told): void {
  const notes = notesOf(told);
  if (notes.length > 0) receipt.put("notes.items", notes);
}

export function putReplaced(receipt: Pick<Receipt<typeof WRITE_NOTES>, "put">, told: Told): void {
  const replaced = replacedItems(told);
  if (replaced.length > 0) receipt.put("replaced.items", replaced);
  putNotes(receipt, told);
}
