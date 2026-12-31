import { tryDamagedCells } from "../helpers/damaged-cell-grid.js";
import { callOf, REQUEST_WRITES } from "../helpers/rest-write-entries.js";

tryDamagedCells(REQUEST_WRITES, callOf);
