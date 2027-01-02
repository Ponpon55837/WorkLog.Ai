// The shorter wording tried in place of the present one, by question and draft: what turns a line of the server's.

/** A record of a list whose verification nobody can read says so in its status, in place of `not_supplied` with a list
 * of unreadable fields further on that only the detail needs. The quotes of a line may be escaped. */
const statusUnreadable = (line) =>
  line.replace(
    /(\\*"verificationStatus\\*":\\*")not_supplied((?:(?!verificationStatus).)*?),\\*"unreadable\\*":\[\\*"verification\\*"\]/g,
    "$1unreadable$2",
  );

export const DRAFTS = { s1: { a: statusUnreadable }, s8: { a: statusUnreadable } };
