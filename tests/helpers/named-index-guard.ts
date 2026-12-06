import { DatabaseSync } from "node:sqlite";
import { afterEach } from "vitest";
import * as schema from "../../packages/storage/src/database-schema.ts";

// What SQLite is asked, not what the source says: a statement product code prepares may name an index only through
// `NAMED_READ_INDEXES` (`throughIndex`), whatever case, spacing or string joining built its text. The source check in
// `session-list-plans.test.ts` reads the files; this one reads every statement a test makes the product prepare. SQL
// a test prepares itself is free to name any index.

// The issue-repro check runs this setup against the base build too, whose source may have no list: there it checks
// nothing, since the contract is this build's.
const NAMED_READ_INDEXES: Readonly<Record<string, unknown>> | undefined = (
  schema as { NAMED_READ_INDEXES?: Readonly<Record<string, unknown>> }
).NAMED_READ_INDEXES;
const HINT = /\bINDEXED\s+BY\s+["'`[]?(\w+)/gi;
const LISTED = new Set(Object.keys(NAMED_READ_INDEXES ?? {}).map((name) => name.toLowerCase()));
/** A stack frame in a package's or an app's source. */
const PRODUCT_FRAME = /[\\/](?:packages|apps)[\\/][^\\/]+[\\/]src[\\/]/;
const THIS_FILE = /named-index-guard/;
const unlisted: string[] = [];

/** Whether the code that called `prepare` is product code: the first stack frame outside this file. */
function preparedByProduct(): boolean {
  const caller = (new Error().stack ?? "")
    .split("\n")
    .slice(1)
    .find((frame) => !THIS_FILE.test(frame));
  return caller !== undefined && PRODUCT_FRAME.test(caller);
}

const prepare = DatabaseSync.prototype.prepare;
if (NAMED_READ_INDEXES)
  DatabaseSync.prototype.prepare = function (this: DatabaseSync, ...args: Parameters<DatabaseSync["prepare"]>) {
    const [sql] = args;
    if (typeof sql === "string" && /\bINDEXED\s+BY\b/i.test(sql)) {
      const names = [...sql.matchAll(HINT)].map((match) => match[1]!);
      const outside = names.filter((name) => !LISTED.has(name.toLowerCase()));
      if (outside.length > 0 && preparedByProduct()) {
        const message = `Product code named an index outside NAMED_READ_INDEXES (${outside.join(", ")}): ${sql}`;
        unlisted.push(message);
        throw new Error(message);
      }
    }
    return prepare.apply(this, args);
  };

// Product code can catch the error and answer anyway; the test still fails.
afterEach(() => {
  const found = unlisted.splice(0);
  if (found.length > 0) throw new Error(found.join("\n"));
});
