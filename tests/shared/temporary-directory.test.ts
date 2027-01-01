// The one test of this file removes everything made so far, the folder that stands for the home directory included.
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { makeTemporaryDirectory, removeTemporaryDirectories } from "../helpers/temporary-directory.js";

it("the folders of a test go when its file ends, whether or not it removed them", () => {
  const folders = [makeTemporaryDirectory("wi-kept-"), makeTemporaryDirectory("wi-removed-")];
  writeFileSync(join(folders[0]!, "file"), "synthetic");
  rmSync(folders[1]!, { recursive: true });
  removeTemporaryDirectories();
  expect(folders.filter((folder) => existsSync(folder))).toEqual([]);
});
