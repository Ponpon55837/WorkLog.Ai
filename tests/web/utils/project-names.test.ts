import { describe, expect, it } from "vitest";
import { projectDisplayNames, type NamedProject } from "../../../apps/web/src/utils/project-names.js";

const names = (...projects: NamedProject[]) => [...projectDisplayNames(projects).values()];
const api = (id: string, rootPath?: string): NamedProject => ({ id, name: "api", ...(rootPath ? { rootPath } : {}) });

describe("the names projects are chosen by", () => {
  it("leaves a name that only one project has as it is", () => {
    expect(names(api("1111", "/work/a/api"), { id: "2222", name: "web", rootPath: "/work/b/web" })).toEqual([
      "api",
      "web",
    ]);
  });

  it("adds the fewest folders that tell namesakes apart", () => {
    expect(names(api("1111", "/work/alpha/api"), api("2222", "/work/beta/api"))).toEqual([
      "api · alpha/api",
      "api · beta/api",
    ]);
    expect(names(api("1111", "/work/api-old"), api("2222", "/work/api-new"))).toEqual([
      "api · api-old",
      "api · api-new",
    ]);
  });

  it("goes as deep as each of three needs, on either separator", () => {
    expect(names(api("1111", "/a/x/src/api"), api("2222", "/a/y/src/api"), api("3333", "C:\\work\\lib\\api"))).toEqual([
      "api · x/src/api",
      "api · y/src/api",
      "api · lib/api",
    ]);
  });

  it("adds a short ID where no folder tells them apart", () => {
    expect(names(api("aaaa-1", "/work/api"), api("bbbb-2", "/work/api"))).toEqual([
      "api · work/api · aaaa",
      "api · work/api · bbbb",
    ]);
    expect(names(api("abcde1"), api("abcdf2"), api("9999", "/work/api"))).toEqual([
      "api · abcde",
      "api · abcdf",
      "api · api",
    ]);
  });
});
