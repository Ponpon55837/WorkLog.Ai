import { callOf, KNOWLEDGE_WRITES, REQUEST_WRITES, SESSION_WRITES } from "../helpers/rest-write-entries.js";
import { tryDamagedCells } from "../helpers/damaged-cell-grid.js";
import { KNOWN } from "../helpers/damaged-cell-known.js";

tryDamagedCells({ ...SESSION_WRITES, ...KNOWLEDGE_WRITES, ...REQUEST_WRITES }, callOf, KNOWN);
