// call-site-keys.mjs <root>: the key of every SQL call site, one per line. A card that does not touch SQL leaves it as it
// was: run it on both trees and compare with `diff`.
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const lists = pathToFileURL(join(resolve(process.argv[2]), "packages/storage/bench/lib/call-sites.mjs"));
const { scanCallSites } = await import(lists.href);
for (const key of scanCallSites()
  .sites.map((site) => site.key)
  .sort())
  console.log(key);
