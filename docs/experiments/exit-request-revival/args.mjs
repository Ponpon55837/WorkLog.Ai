// Takes `--table <name>` out of the arguments before ../exit-open-requests/report.mjs, which refuses it, reads them.
import process from "node:process";

const given = process.argv.slice(2);
const at = given.indexOf("--table");
export const TABLE_NAME = at < 0 ? undefined : (given[at + 1] ?? "");

if (at >= 0) process.argv = [process.execPath, "", ...given.toSpliced(at, 2)];
