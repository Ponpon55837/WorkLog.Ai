// Which product tree each question is about, by the folder names under the trees' folder.
import { join } from "node:path";

/** What is read in place of a stored value nobody can read is in a later branch than the rest. */
const IN_B = ["new-n9", "new-n10"];

/** `old`: the integration branch before these texts, the same for every question. */
export const treeOf = (trees, question, version = "new") =>
  join(trees, version === "old" ? "old" : IN_B.includes(question) ? "b" : "a");
