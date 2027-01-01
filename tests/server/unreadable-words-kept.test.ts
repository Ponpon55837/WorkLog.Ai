import { describe } from "vitest";
import { REST_READS, REST_SENT_AGAIN } from "../helpers/damaged-cell-entries.js";
import { callOf, KNOWLEDGE_WRITES, REQUEST_WRITES, SESSION_WRITES } from "../helpers/rest-write-entries.js";
import { keepsEveryWord } from "../helpers/words-kept.js";

describe("a route says what the store says cannot be read", () => {
  keepsEveryWord(
    { ...REST_READS, ...SESSION_WRITES, ...KNOWLEDGE_WRITES, ...REQUEST_WRITES, ...REST_SENT_AGAIN },
    callOf,
    [],
  );
});
