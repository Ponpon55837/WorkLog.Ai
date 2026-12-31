import type { SessionSideEffects } from "@work-intelligence/core";
import { boundOf, oneOf, type Leaf, type Receipt, type Shape } from "./receipt-shape.js";

/**
 * What a write changed beside what it was asked, where that depends on what the Session held: the Agent cannot know it
 * before the call, so the receipt says it in a sentence. In the order they are told.
 */
const READ_IT = "The Session's history keeps it: read it (work_get_session), put back what still holds, tell the user.";
const NOTES = {
  text_replaced: `This write replaced the user's text in these fields (author unknown: perhaps theirs). ${READ_IT}`,
  text_replaced_unknown: `This write replaced text in these fields that may be the user's. ${READ_IT}`,
  held: "Items you left off nextSteps are still pending: the user added them, or a cleanup request holds them. Do not say they are closed.",
} as const;
type NoteCode = keyof typeof NOTES;
const NOTE_CODES = Object.keys(NOTES) as NoteCode[];

/** The contract's half of the notes: what every one of these writes does, and where it says what this one did. */
export const WRITE_NOTES_CONTRACT =
  " `notes`: what this write also changed; do what each says. `replaced`: fields whose text was not yours.";

/** Every text field a write can replace (`ReplacedText.field`). */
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

export const REPLACED_ITEM = {
  field: oneOf(...REPLACED_FIELDS),
  author: oneOf("unknown"),
} as const satisfies Shape;
export const NOTE_ITEM = { code: oneOf(...NOTE_CODES), say: oneOf(...Object.values(NOTES)) } as const satisfies Shape;

const noteOf = (code: NoteCode) => ({ code, say: NOTES[code] });

/** What a write did beside its request: the results' own fields, and how many items it left pending off the list. */
type Told = SessionSideEffects & { held?: number };

export const replacedItems = ({ replaced = [] }: Told) =>
  replaced.map(({ field, author }) => ({ field, ...(author ? { author } : {}) }));

export function notesOf({ replaced = [], held = 0 }: Told) {
  const byUser = replaced.some(({ author }) => author === undefined);
  const holds: Record<NoteCode, boolean> = {
    text_replaced: byUser,
    text_replaced_unknown: replaced.length > 0 && !byUser,
    held: held > 0,
  };
  return NOTE_CODES.filter((code) => holds[code]).map(noteOf);
}

const widthOf = (items: readonly number[]): Leaf => ({ width: 1 + items.reduce((sum, item) => sum + item + 1, 0) });
/** The two lists in a receipt without the finalize limit: whole, each field and each note at most once. */
export const WRITE_NOTES = {
  replaced: { items: widthOf(REPLACED_FIELDS.map(() => boundOf(REPLACED_ITEM))) },
  notes: { items: widthOf(NOTE_CODES.map((code) => JSON.stringify(noteOf(code)).length)) },
} as const satisfies Shape;

export function putNotes(receipt: Pick<Receipt<Pick<typeof WRITE_NOTES, "notes">>, "put">, told: Told): void {
  const notes = notesOf(told);
  if (notes.length > 0) receipt.put("notes.items", notes);
}

export function putReplaced(receipt: Pick<Receipt<typeof WRITE_NOTES>, "put">, told: Told): void {
  const replaced = replacedItems(told);
  if (replaced.length > 0) receipt.put("replaced.items", replaced);
  putNotes(receipt, told);
}
