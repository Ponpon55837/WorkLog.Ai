// Which product tree each question is about, by the folder names under the trees' folder.
import { join } from "node:path";

/** What is read in place of a stored value nobody can read is in a later branch than the rest. */
const IN_B = ["new-n9", "new-n10"];

/** Versions that are a tree of their own, whose worlds are in a folder of their own too: `c` has the texts chosen here. */
export const WHOLE = ["old", "c"];

/** `old`: the integration branch before these texts, the same for every question. */
export const treeOf = (trees, question, version = "new") =>
  join(trees, WHOLE.includes(version) ? version : IN_B.includes(question) ? "b" : "a");
