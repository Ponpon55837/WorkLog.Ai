// Seeds the scenarios of this test with the store of the tree this file is in: `seed.ts <outDir> [name,...]`.
import { resolve } from "node:path";
import { seedWorlds } from "../comprehension-p3/seed-worlds.js";
import { SCENARIOS } from "./worlds.js";

seedWorlds(SCENARIOS, resolve(process.argv[2]!), process.argv[3]?.split(","));
