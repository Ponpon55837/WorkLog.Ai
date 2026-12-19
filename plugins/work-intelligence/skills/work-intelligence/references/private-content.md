# Private content

Read this guide with the core [Work Intelligence skill](../SKILL.md) before you write text holding a `<private>…</private>` block to a Session that already exists. The field shape of `privateSelection` is in each operation's input schema; this guide says when you need it and how to count.

## What hides a block

The operation decides, not the text.

- **New record** (the first finalize with an idempotencyKey, a new evidence note, a Knowledge record): every complete block in what you send becomes `[REDACTED:private_block]`. A list field (a `workSummary` section, `verification.gaps`) is one text, so a block may open in one item and close in a later item of the same list. A block never spans two fields.
- **Append** (`work_update_session_summary` with `mode: "append"`): the blocks in the text you send are hidden. A block that opens in the stored summary and closes in your text needs a selection.
- **In place** (finalizing again with a start record's idempotencyKey, `work_update_session_summary` with `mode: "replace"`, `work_update_session_work_summary`): each field is sent whole. The server cannot tell a tag you wrote now from one the field already held as text, so it hides no block unless `privateSelection` names it. Anything not selected is stored as you sent it, tags included.
- **No selection possible** (`work_update_session_title`, `verification` in `work_update_session_metadata`): never send private content there.

Without a valid selection, do not send the private content: leave it out, or ask the user.

## Making a selection

1. **Version.** Take `session.writeRevision` from the start receipt, from an update receipt, from a finalize receipt that carries `privateTagWarnings`, or from any `work_get_session` read; every view and a `session_unchanged` answer carry it. Any write to the Session moves it, a metadata update included, so read it right before you write.
2. **Text.** Build each field exactly as it will be stored: a string is trimmed; a list is its items, each trimmed, empty items dropped, joined by one line break.
3. **Offsets.** For each block, `start` is the offset of its `<private>` and `end` the offset just after its `</private>`, in UTF-16 code units of that text (JavaScript string indexes). A range must be one whole block; ranges of a field are in order and do not overlap.
4. **Send** `privateSelection: { baseVersion, blocks: [{ field, start, end }] }` in the same call. `field` is one of `title`, `summary`, `workSummary.outcomes`, `workSummary.scope`, `workSummary.decisions`, `workSummary.verification`, `workSummary.nextSteps`, `verification.summary`, `verification.gaps`; an operation for one field may leave it out.

Example: completing a start record whose receipt gave `writeRevision: "k3f….4"`, with `summary: "Rotated the key <private>old value abc</private>."`:

```json
{ "privateSelection": { "baseVersion": "k3f….4", "blocks": [{ "field": "summary", "start": 16, "end": 48 }] } }
```

The stored summary is `Rotated the key [REDACTED:private_block].`

## When it is refused

`outcome: "private_selection_rejected"` stores nothing, and the idempotencyKey is not used up. `reason` says why:

- `stale_version`: the Session was written after you read it. Read it again (`currentVersion` is its version now, but read the text too: it may have changed), select again in the text you now send, and resend with the same idempotencyKey.
- `not_a_block`: a range is not one whole block of the text the field will hold, or two ranges overlap or are out of order. Recount on the stored form of the text (step 2).
- `field_not_written`: a range names a field this call does not send. A field you do not send stays as it is; nothing in it can be selected.

## Reading the receipt

`privateTagWarnings` (`fields`, `unclosed`, `stray`) counts tags stored as text. After an in-place write it means a block was not selected and its content is stored in plain: send the field again with a selection, using the receipt's `writeRevision`. After a new record or an append it means a tag had no partner in what you sent: remove it, or send both tags in one write.

A marker cannot be turned back into its text, and a block stored as text is shown as written wherever the Session is read or exported.

Until 1.7.28 an in-place replace hid every block in the text sent; it now hides only the blocks selected.
