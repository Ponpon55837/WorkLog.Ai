// D. `overruled`, `keepLocalVerdict` and `chosenCitations` under the vectors: walked or not, and what they change.
//   node run-rewrites.mjs
import { check, finish } from "../p40-version-trigger/lib.mjs";
import { patterns } from "./chains.mjs";
import { clean, line, pairs, shortest, total } from "./print.mjs";
import { runAll } from "./pool.mjs";
import { SCENES } from "./rewrites.mjs";

const OFF = ["overruled", "keepLocalVerdict"];
const scenes = Object.keys(SCENES).flatMap((scene) => [[], OFF].map((off) => ({ kind: "rewrite", scene, off, strategy: "newer-wins" })));
const chains = [[], OFF].flatMap((off) => ["items", "verdicts"].flatMap((alphabet) => patterns(4, 2, 3).map((pattern) => ({ kind: "chains", rule: "causes", off, alphabet, pattern, count: 2 }))));
const answers = await runAll([...scenes, ...chains]);
const at = (scene, off) => answers.find((each) => each.scene === scene && (each.off.length > 0) === off);
for (const scene of Object.keys(SCENES)) {
  console.log(scene);
  for (const off of [false, true]) {
    const { walked, listed, middle, end, open, silent } = at(scene, off);
    if (!off) console.log(`  walked: ${walked.map((each) => `${each.what} (vectors: ${each.verdict})`).join(", ") || "none"}`);
    console.log(`  ${off ? "off" : "on "}: ${middle} => ${end}; listed ${listed.join(", ") || "nothing"}; open at the end ${open}; lost in no list ${silent}`);
  }
}
console.log("every short history of one Session (up to 4 steps, 3 of them edits): its list drops or lists the row, somebody answers it");
const sums = new Map();
for (const alphabet of ["items", "verdicts"])
  for (const off of [[], OFF]) {
    const own = answers.filter((each) => each.kind === "chains" && each.alphabet === alphabet && each.off.length === off.length);
    const sum = total(own);
    sums.set(`${alphabet} ${off.length > 0}`, sum);
    console.log(`  ${alphabet}, ${off.length ? "off" : "on"}: ${line(sum)}\n      walked: ${pairs(sum.walked)}${shortest(own) ? `\n      shortest: ${shortest(own).example} [${shortest(own).first}]` : ""}`);
  }
console.log("");
const names = Object.keys(SCENES);
const walks = (scene, what) => at(scene, false).walked.some((each) => each.what === what);
check("the recorder sees each of the three walked", ["overruled", "keepLocalVerdict", "chosenCitations"].every((what) => names.some((scene) => walks(scene, what))));
const agree = names.filter((scene) => scene.startsWith("overruled") && at(scene, false).walked.every(({ verdict }) => verdict !== "diverged"));
check(`overruled where the vectors order the item (${agree.length} scenes): the same rows and vectors without it`, agree.length > 0 && agree.every((scene) => at(scene, false).end === at(scene, true).end));
const apart = names.filter((scene) => scene.startsWith("overruled") && !agree.includes(scene));
check(`overruled where the item diverged (${apart.length} scenes): it settles the listed row; without it the row stays and is listed`, apart.length > 0 && apart.every((scene) => at(scene, false).open === 0 && at(scene, true).open > 0));
check("keepLocalVerdict: only data without the time of the withdrawal walks it", walks("verdict taken back without a time (old data)", "keepLocalVerdict") && !walks("verdict taken back with its time (today)", "keepLocalVerdict"));
check("both off: no scene and no short history loses an edit in no list", names.every((scene) => at(scene, true).silent === 0) && ["items", "verdicts"].every((alphabet) => clean(sums.get(`${alphabet} true`))));
const cited = names.filter((scene) => scene.startsWith("citation"));
check(`chosenCitations (${cited.length} scenes): walked in each; no row ends with equal vectors and other content but for an emptied citation`, cited.every((scene) => walks(scene, "chosenCitations") && at(scene, false).split === 0 && at(scene, false).silent === 0));
console.log("\nwrong version (must be caught)");
check(`keepLocalVerdict left in: the withdrawal is lost in no list, ${at("verdict taken back without a time (old data)", false).silent} cells`, at("verdict taken back without a time (old data)", false).silent > 0);
finish();
