// Seeds the scenarios of both rounds: `seed.ts <outDir> [name,...]`.
import { resolve } from "node:path";
import { seedWorlds } from "./seed-worlds.js";
import { SCENARIOS } from "./worlds.js";
import { ROUND_TWO } from "./worlds2.js";

seedWorlds({ ...SCENARIOS, ...ROUND_TWO }, resolve(process.argv[2]!), process.argv[3]?.split(","));
