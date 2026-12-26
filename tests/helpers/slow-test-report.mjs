// Lists the tests that took longer than 2 seconds, from the JUnit reports of this job (#656). A report only: it never
// fails, so a missing folder (a step before the tests failed) says so and ends.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import console from "node:console";

const SLOW_SECONDS = 2;
const directory = process.argv[2] ?? "test-reports";
const files = existsSync(directory) ? readdirSync(directory).filter((name) => name.endsWith(".xml")) : [];
const slow = files
  .flatMap((name) =>
    [...readFileSync(join(directory, name), "utf8").matchAll(/<testcase\b[^>]*>/g)].map(([tag]) => {
      const attribute = (key) => new RegExp(`\\s${key}="([^"]*)"`).exec(tag)?.[1] ?? "";
      return { seconds: Number(attribute("time")), test: `${attribute("classname")} > ${attribute("name")}` };
    }),
  )
  .filter(({ seconds }) => seconds > SLOW_SECONDS)
  .sort((left, right) => right.seconds - left.seconds);

console.log(`${files.length} report files; ${slow.length} tests over ${SLOW_SECONDS} s`);
for (const { seconds, test } of slow) console.log(`${seconds.toFixed(2)}s  ${test}`);
