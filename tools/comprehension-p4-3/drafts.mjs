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

export const DRAFTS = {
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
};
