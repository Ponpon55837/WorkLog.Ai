// A. The four requirements against the three designs of the brief and the side table, then against wrong versions.
import { DESIGNS, flag, side, trigger, writer } from "./designs.mjs";
import { check, finish } from "./lib.mjs";
import { broken, brokenByProductDeletion, seed } from "./properties.mjs";

const world = seed("world");
const show = (failures) => failures.slice(0, 4).join("; ") + (failures.length > 4 ? ` (+${failures.length - 4})` : "");

for (const design of DESIGNS) {
  for (const recursive of [false, true]) {
    const { failures, updates } = broken(world, design, { recursive });
    check(`${design.name}: 1 to 4 hold, recursive_triggers ${recursive ? "on" : "off"} (${updates} row changes)`, failures.length === 0, show(failures));
  }
  const { emptied, moved } = brokenByProductDeletion(world, design);
  check(`${design.name}: the product's deleteSession empties ${emptied} rows and gives no version`, emptied >= 4 && moved.length === 0, moved.join());
}

console.log("\nwrong versions (each must fail, and says which requirement caught it)");
const WRONG = [
  ["compares with <> instead of IS NOT", trigger, { options: { op: "<>" } }, "1 allocation"],
  ["emptying a reference counts as a change", trigger, { options: { clearing: "none" } }, "3 deletion"],
  ["any confirmation set to NULL is a clearing", side, { options: { clearing: "null-is-clearing" } }, "1 allocation"],
  ["the baseline's triggers do not know the version columns", trigger, { options: { withoutCondition: true } }, "4 stamps"],
  ["import leaves the version the trigger gave", side, { forgetVersion: true }, "2 import"],
  ["import forgets the flag", { ...flag, begin() {}, importUpdate: trigger.importUpdate, importInsert: (db, t, row) => flag.insert(db, t, row) }, {}, "2 import"],
  ["the flag is left on after an import", { ...flag, end() {} }, {}, "1 allocation"],
  ["a write that does not use the write function", writer, { rawWrites: true }, "1 allocation"],
];
for (const [name, design, setup, requirement] of WRONG) {
  const { failures } = broken(world, design, setup);
  check(`${name}: ${show(failures)}`, failures.some((failure) => failure.startsWith(requirement)));
}
finish();
