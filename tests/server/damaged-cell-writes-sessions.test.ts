import { OTHER_SESSION_WRITES } from "../helpers/damaged-cell-entries.js";
import { tryDamagedCells } from "../helpers/damaged-cell-grid.js";
import { callOf } from "../helpers/rest-write-entries.js";

tryDamagedCells(OTHER_SESSION_WRITES, callOf);
