import { defineConfig, mergeConfig } from "vitest/config";
import coverage from "./vitest.coverage.config.ts";

// One shard of the coverage run (ci.yml, `storage-part-ubuntu-latest`): it writes what it measured as a blob, and
// `test:coverage --merge-reports` judges every shard's together. A floor holds for the whole suite, so none is kept here.
const shard = mergeConfig(coverage, defineConfig({ test: { reporters: ["blob"] } }));
shard.test!.coverage = { ...shard.test!.coverage, reporter: [], thresholds: undefined };

export default shard;
