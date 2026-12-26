// Related work over random histories (#659): read through the path index, the answer is the one that comparing the files
// of every Session of the project gives, however their paths are spelled.
import { describe, expect, it } from "vitest";
import { runRelatedHistories } from "../helpers/related-work-world.js";

const COUNT = Number(process.env.WI_RELATED_HISTORIES ?? 60);
const FIRST = Number(process.env.WI_RELATED_FIRST ?? 0);
const KINDS = [
  ...["add", "files", "odd files", "confirm", "void", "restore", "retime", "link", "unlink", "delete", "move"],
  ...["rename project", "move root", "pause", "build again", "asked under a write lock"],
  ...["partial", "whole", "whole with items", "whole with five"],
];

describe("related work over random histories", () => {
  it("is what the facts give", { timeout: 600_000 }, () => {
    const totals = runRelatedHistories(FIRST, COUNT, 12);
    if (process.env.WI_RELATED_HISTORIES) console.log(JSON.stringify(totals));
    for (const kind of KINDS) expect(totals[kind], kind).toBeGreaterThan(0);
  });
});
