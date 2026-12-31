import { tryDamagedCells } from "../helpers/damaged-cell-grid.js";
import { callOf } from "../helpers/rest-write-entries.js";
import { DELETIONS } from "../helpers/damaged-cell-entries.js";

tryDamagedCells(DELETIONS, callOf);
