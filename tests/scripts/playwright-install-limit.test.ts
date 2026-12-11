// Every Playwright install step in .github/workflows has its own limit of at most 8 minutes and fails its job when it
// runs out (#659, CI ruling 2026-12-11, point 8; docs/testing.md, "安裝上限").
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const workflowsDirectory = fileURLToPath(new URL("../../.github/workflows/", import.meta.url));
const limitMinutes = 8;

function indentOf(line: string) {
  return line.length - line.trimStart().length;
}

// Each step that runs `playwright install`: the lines from its `- ` item to the next item or the end of its list.
function installSteps() {
  const steps: { at: string; lines: string[] }[] = [];
  for (const file of readdirSync(workflowsDirectory).filter((name) => /\.ya?ml$/.test(name))) {
    const lines = readFileSync(join(workflowsDirectory, file), "utf8").split("\n");
    lines.forEach((line, index) => {
      if (!/playwright\s+install/.test(line) || line.trimStart().startsWith("#")) return;
      let start = index;
      while (start > 0 && !/^\s*- /.test(lines[start]!)) start -= 1;
      const depth = indentOf(lines[start]!);
      let end = start + 1;
      while (
        end < lines.length &&
        (lines[end]!.trim() === "" || lines[end]!.trimStart().startsWith("#") || indentOf(lines[end]!) > depth)
      )
        end += 1;
      steps.push({ at: `${file}:${index + 1}`, lines: lines.slice(start, end) });
    });
  }
  return steps;
}

describe("Playwright install steps", () => {
  const steps = installSteps();

  it("are found in ci.yml, release.yml and scale-bench.yml", () => {
    expect(new Set(steps.map((step) => step.at.split(":")[0]))).toEqual(
      new Set(["ci.yml", "release.yml", "scale-bench.yml"]),
    );
  });

  it.each(steps.map((step) => [step.at, step.lines] as const))(
    "%s has timeout-minutes of at most 8 and no continue-on-error",
    (_, lines) => {
      const limit = lines.map((line) => /^\s*-?\s*timeout-minutes:\s*(\S+)\s*$/.exec(line)?.[1]).find(Boolean);
      expect(limit, "timeout-minutes on the step").toBeDefined();
      expect(Number(limit)).toBeGreaterThan(0);
      expect(Number(limit)).toBeLessThanOrEqual(limitMinutes);
      expect(lines.filter((line) => /continue-on-error/.test(line))).toEqual([]);
    },
  );
});
