// 改壞一條式子（wrong）或刪掉一條規則（off），各重跑隨機歷史，看哪一條不變式變紅。每一份都用 `timeout 120` 包起來。
// node run-variants.mjs wrong|off [第幾批 共幾批] ；WHOLE_STEPS 每一份的步數（預設 900）。
import { URL } from "node:url";
import { execFile } from "node:child_process";
const LISTS = {
  wrong: [
    "a state time counts by its value",
    "a flip is a version",
    "a clearing is a version",
    "a write time is content",
    "reports are not recorded",
    "an empty vector is older",
    "divergence applies",
    "export the emptied column",
    "the cursor returns anywhere",
    "own ID alone",
    "take back keeps the author",
    "restore keeps the author",
    "held one step",
    "confirm sees nothing",
    "confirm: time compares",
    "a withdrawal is not merged",
    "the file's vector is not written",
    "no comparison after the write",
    "a choice is no version",
    "export the shown status",
    "take back keeps what went with it",
  ],
  off: ["cleared references", "put back", "deletion record", "flag", "answer", "seen", "report merge"],
};
const [kind = "wrong", part = "0", parts = "1"] = process.argv.slice(2);
const variants = LISTS[kind].filter((_, index) => index % Number(parts) === Number(part));
const steps = process.env.WHOLE_STEPS ?? "900";
const one = (variant, computers) =>
  new Promise((resolve) =>
    execFile(
      "timeout",
      ["120", process.execPath, new URL("run-random.mjs", import.meta.url).pathname, computers, steps, "60", "7000"],
      {
        env: {
          ...process.env,
          WHOLE_JOBS: "1",
          EXAMPLES: "1",
          [kind === "wrong" ? "WHOLE_WRONG" : "WHOLE_OFF"]: variant,
        },
        maxBuffer: 1 << 26,
      },
      (error, stdout) =>
        resolve({
          code: error?.code ?? 0,
          faults: [...stdout.matchAll(/^BAD (.*)$/gm)].map(([, text]) => text),
          examples: [...stdout.matchAll(/^ {6}(seed.*)$/gm)].map(([, text]) => text.slice(0, 260)),
        }),
    ),
  );
const queue = [...variants];
let green = 0;
await Promise.all(
  Array.from({ length: 4 }, async () => {
    for (let variant; (variant = queue.shift());) {
      let result = await one(variant, "2");
      let computers = 2;
      if (result.faults.length === 0 && result.code === 0) [result, computers] = [await one(variant, "3"), 3];
      if (result.faults.length === 0) green += 1;
      console.log(
        `${result.faults.length ? "red  " : result.code ? `exit ${result.code}` : "GREEN"} ${variant} [${computers}]: ${result.faults.join("; ") || "-"}${process.env.EXAMPLES && result.examples[0] ? `\n        ${result.examples.join("\n        ")}` : ""}`,
      );
    }
  }),
);
console.log(`${variants.length} variants, ${green} green`);
