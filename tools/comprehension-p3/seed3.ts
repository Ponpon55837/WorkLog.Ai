// Seeds the scenarios of the third round: `seed3.ts <outDir>`.
import { resolve } from "node:path";
import { seedWorlds } from "./seed-worlds.js";
import { ROUND_THREE } from "./worlds3.js";

seedWorlds(ROUND_THREE, resolve(process.argv[2]!));
