// The jobs that open a browser run in Playwright's own image, which holds the browsers and their system packages, so no
// job waits for an apt mirror (docs/testing.md, "瀏覽器映像"):
//
//   ∀ job: opens a browser ⟹ its image version = the @playwright/test version of pnpm-lock.yaml, pinned by digest
//   ∀ step: it installs no browser
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const root = new URL("../../", import.meta.url);
const read = (path: string) => readFileSync(fileURLToPath(new URL(path, root)), "utf8");

type Job = { container?: { image?: string }; steps?: { run?: string }[] };
const jobs = readdirSync(fileURLToPath(new URL(".github/workflows/", root)))
  .filter((name) => /\.ya?ml$/.test(name))
  .flatMap((file) =>
    Object.entries((parse(read(`.github/workflows/${file}`)) as { jobs: Record<string, Job> }).jobs).map(
      ([name, job]) => ({ at: `${file} ${name}`, job, commands: (job.steps ?? []).map((step) => step.run ?? "") }),
    ),
  );
const locked = /^ {2}'@playwright\/test@([^']+)':$/m.exec(read("pnpm-lock.yaml"))?.[1];

describe("Playwright image", () => {
  it("is what every job that opens a browser runs in, at the locked version and pinned by digest", () => {
    const opening = jobs.filter(({ commands }) => commands.some((run) => /test:e2e|verify:repros/.test(run)));

    expect(opening.map(({ at }) => at)).toEqual(
      expect.arrayContaining(["ci.yml e2e-browser", "release.yml e2e-browser", "equivalence.yml equivalence"]),
    );
    expect(locked).toBeDefined();
    for (const { at, job } of opening) {
      expect(job.container?.image, at).toMatch(
        new RegExp(`^mcr\\.microsoft\\.com/playwright:v${locked!.replaceAll(".", "\\.")}-[a-z]+@sha256:[0-9a-f]{64}$`),
      );
    }
  });

  it("leaves no step that installs a browser", () => {
    const installing = jobs.filter(({ commands }) => commands.some((run) => /playwright\s+install/.test(run)));

    expect(installing.map(({ at }) => at)).toEqual([]);
  });
});
