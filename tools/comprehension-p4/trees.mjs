// Which product tree each question is about, by the folder names under the trees' folder.
import { join } from "node:path";

const TREE_OF = {
  ...{ q12: "yi", q13: "bing", q14: "bing", q15: "bing", q16: "bing" },
  ...{ q9: "ding", q11: "ding", q17: "ding" },
};

/** `old`: the integration branch before the merge, the same for every question. */
export const treeOf = (trees, question, version) =>
  join(trees, version === "base" ? "old" : (TREE_OF[question] ?? "jia"));
