// Writes one world to a folder, kept for run-cost.mjs. Usage: node seed.mjs <records> <new folder>
import { mkdirSync } from "node:fs";
import console from "node:console";
import process from "node:process";
import { random, settle, world } from "./world.mjs";

const N = Number(process.argv[2]);
const dir = process.argv[3];
mkdirSync(dir);
const next = random(20270102);
const pick = (list) => list[Math.floor(next() * list.length)];
const common = [["fix", 0.4], ["update", 0.35], ["page", 0.25], ["error", 0.2], ["list", 0.2], ["login", 0.03], ["export", 0.08]];
const filler = Array.from({ length: 3000 }, (_, i) => `term${i.toString(36)}`);
const text = () => {
  const words = common.filter(([, share]) => next() < share).map(([word]) => word);
  while (words.length < 14) words.push(pick(filler));
  return words.join(" ");
};
const file = () => `src/part-${Math.floor(next() * 40)}/file-${Math.floor(next() * 25)}.ts`;
const w = world({ file: true, dir });
const { root } = w.addProject("cost");
for (let i = 0; i < N; i += 1) {
  if (i % 5 === 4) w.knowledge(root, text().slice(0, 100), { body: text(), appliesTo: [`src/part-${i % 40}/**`] });
  else
    w.session(root, text().slice(0, 100), {
      summary: text(),
      changedFiles: [file(), file()],
      decisions: i % 4 === 0 ? [text()] : [],
      nextSteps: i % 50 === 0 ? [text()] : [],
    });
}
settle(w.store);
w.store.close();
console.log("seeded", N, root);
