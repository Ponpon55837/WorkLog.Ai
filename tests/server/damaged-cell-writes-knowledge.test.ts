import { REST_SENT_AGAIN } from "../helpers/damaged-cell-entries.js";
import { tryDamagedCells } from "../helpers/damaged-cell-grid.js";
import { callOf, KNOWLEDGE_WRITES } from "../helpers/rest-write-entries.js";

tryDamagedCells({ ...KNOWLEDGE_WRITES, ...REST_SENT_AGAIN }, callOf);
