import { callOf, KNOWLEDGE_WRITES } from "../helpers/rest-write-entries.js";
import { describeWriteEntries } from "../helpers/write-entry-matrix.js";

describeWriteEntries(KNOWLEDGE_WRITES, callOf);
