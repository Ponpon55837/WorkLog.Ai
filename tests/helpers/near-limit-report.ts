import type { Reporter, TestCase, TestModule } from "vitest/node";

const usesDefaultLimit = (test: TestCase) => test.options.timeout === test.project.config.testTimeout;

/** Lists, after a run, the tests that took more than half of the limit they have by default. It never fails a run. */
export const nearLimitReport: Reporter = {
  onTestRunEnd(modules: readonly TestModule[]) {
    const near = modules
      .flatMap((module) => [...module.children.allTests()])
      .map((test) => ({ test, ms: test.diagnostic()?.duration ?? 0, limit: test.project.config.testTimeout }))
      .filter(({ test, ms, limit }) => usesDefaultLimit(test) && ms > limit / 2)
      .sort((left, right) => right.ms - left.ms);
    if (near.length === 0) return;
    console.log(`\nTests over half of the default time limit: ${near.length}`);
    for (const { test, ms, limit } of near) {
      console.log(`  ${Math.round(ms)} of ${limit} ms  ${test.module.relativeModuleId} > ${test.fullName}`);
    }
  },
};
