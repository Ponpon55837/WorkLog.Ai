import { describe } from "vitest";
import { MCP_PAGE_CONFIRMED, MCP_READS, MCP_SENT_AGAIN } from "../helpers/damaged-cell-entries.js";
import { callOf } from "../helpers/mcp-write-entries.js";
import { keepsEveryWord, type LeftOut } from "../helpers/words-kept.js";
import { ENTRIES } from "../helpers/write-side-effects.js";

/** What a receipt gives nothing of needs no word in it: the read it points to names the column. */
const LEFT_OUT: readonly LeftOut[] = [
  {
    entries: /^work_(?:update_session_|apply_metadata_backfill$)/u,
    words: ["unreadable workSummary", "unreadable changedFileChanges", "unreadable changedFilesProvenance"],
    why: "the receipt gives the state of the verification and the count of files alone; work_get_session names the rest",
  },
  {
    entries: /^work_(?:update|record)_knowledge/u,
    words: ["unreadable tags", "unreadable references", "unreadable appliesTo", "unreadable conventionWithdrawal"],
    why: "the receipt gives the id, the state and the times; work_get_knowledge_history names the rest",
  },
  {
    entries: /^work_list_sessions$/u,
    words: ["unreadable changedFileChanges", "unreadable changedFilesProvenance"],
    why: "a row gives the count of files and the state of the verification; work_get_session names the rest",
  },
  {
    entries: /^work_get_report(?:_context|$)/u,
    words: [
      "unreadable workSummary",
      "unreadable changedFiles",
      "unreadable changedFileChanges",
      "unreadable changedFilesProvenance",
    ],
    why: "a source is listed by its title, its summary and its state; the sums of the report count the files nobody can read",
  },
];

describe("a receipt says what the store says cannot be read", () => {
  keepsEveryWord({ ...MCP_READS, ...ENTRIES, ...MCP_PAGE_CONFIRMED, ...MCP_SENT_AGAIN }, callOf, LEFT_OUT);
});
