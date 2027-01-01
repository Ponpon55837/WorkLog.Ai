// The shorter wordings tried in place of the present ones, by question and draft: what turns a line of the server's.

const UNREADABLE =
  "The summary this write replaced could not be read, so what you left off its lists is kept: `items` items are still pending, `decisions` decisions stay in the record, off the list. An item still to do: put it back in nextSteps. Done: resolvedOutstandingItemIds. Not needed: ask the user to close it in the Web UI.";
const CHOICES =
  "Still to do: put it back in nextSteps. Done: resolvedOutstandingItemIds. Not needed: ask the user to close it in the Web UI.";

/** The note of a list nobody could read says its two numbers itself, in place of the fields beside it. */
const counting = (say) => (line) =>
  line.replace(
    /(The summary this write replaced could not be read[^"\\]*)(\\?"),\2items\2:(\d+),\2decisions\2:(\d+)/g,
    (told, present, quote, items, decisions) =>
      present === UNREADABLE ? `${say(Number(items), Number(decisions))}${quote}` : told,
  );

/** The details of a note of the history say who replaced the text it keeps, which `source` is read as having written. */
const replacedBy = (line) => line.replace(/(\\*")source(\1:\1(?:agent|web|import)\1\})/g, "$1replacedBy$2");

/** One text in place of another, wherever it is told. */
const reworded = (now, then) => (line) => line.replaceAll(now, then);

export const DRAFTS = {
  "new-n6": {
    a: reworded(
      "handoffContent was long and repeated what looks like credentials, so all of it is stored masked and cannot be read. Tell the user; put what the next Session needs in the work summary (work_update_session_work_summary).",
      "handoffContent was long and repeated what looks like credentials, so it is masked and cannot be read. Put what the next Session needs in the work summary now (work_update_session_work_summary), then tell the user.",
    ),
  },
  "new-n8": {
    a: reworded(
      "The version before yours may hold text the user wrote, which yours lacks. Tell the user: it stays with that version, in the Web UI.",
      "Tell the user: words they wrote may be missing from yours; they stay in the version before, in the Web UI.",
    ),
  },
  "new-n9": {
    a: counting(
      (items, decisions) =>
        `Still pending: ${items} items you left off nextSteps. Still in the record: ${decisions} decisions you left off. The old summary could not be read. Tell the user. ${CHOICES}`,
    ),
    b: counting(
      (items, decisions) =>
        `Tell the user: the ${items} items you left off nextSteps are not closed, they are still pending; the ${decisions} decisions you left off are not deleted. ${CHOICES}`,
    ),
  },
  // What to do about it stands only in the contract of the operation that creates a request, which nobody who fills one reads.
  "new-n15b": {
    a: reworded(
      ", and notCollected then counts the gaps left outside it",
      "; notCollected above 0: gaps left out, request another",
    ),
  },
  "new-n18": { a: replacedBy },
};
