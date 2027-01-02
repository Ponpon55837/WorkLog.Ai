// The shorter wording tried in place of the present one, by question and draft: what turns a line of the server's.

/** A record of a list whose verification nobody can read says so in its status, in place of `not_supplied` with a list
 * of unreadable fields further on that only the detail needs. The quotes of a line may be escaped. */
const statusUnreadable = (line) =>
  line.replace(
    /(\\*"verificationStatus\\*":\\*")not_supplied((?:(?!verificationStatus).)*?),\\*"unreadable\\*":\[\\*"verification\\*"\]/g,
    "$1unreadable$2",
  );

/** And no record whose state nobody can read is given a time it was completed. */
const notCompleted = (line) =>
  statusUnreadable(line).replace(
    /\\*"completedAt\\*":\\*"[^"\\]*\\*",((?:\\*"title\\*":\\*"[^"\\]*\\*",)?\\*"verificationStatus\\*":\\*"unreadable)/g,
    "$1",
  );

const WORDINGS = { a: statusUnreadable, b: notCompleted };
export const DRAFTS = { s1: WORDINGS, s8: WORDINGS };
