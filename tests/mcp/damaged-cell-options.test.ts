import { MCP_READ_OPTIONS } from "../helpers/damaged-cell-options.js";
import { tryDamagedCells } from "../helpers/damaged-cell-grid.js";
import { callOf } from "../helpers/mcp-write-entries.js";

tryDamagedCells(MCP_READ_OPTIONS, callOf);
