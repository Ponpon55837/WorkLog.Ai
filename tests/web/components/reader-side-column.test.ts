// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "vue/compiler-sfc";

interface Node {
  type: number;
  tag?: string;
  props?: { type: number; name: string; arg?: { content?: string } }[];
  children?: Node[];
}

const ELEMENT = 1;
const ATTRIBUTE = 6;
const SOURCE = join(__dirname, "../../../apps/web/src");

const hasSideSlot = (node: Node) =>
  (node.children ?? []).some(
    (child) =>
      child.tag === "template" &&
      child.props?.some((prop) => prop.name === "slot" && prop.arg?.content === "side") === true,
  );
const declares = (node: Node) =>
  node.props?.some((prop) => prop.type === ATTRIBUTE && ["facts", "side-column"].includes(prop.name)) === true;

/** Every `<Workbench>` and `<UiSidePanel>` given a side column, with whether it says so. */
function readersWithSideColumn() {
  const found: { file: string; declared: boolean }[] = [];
  for (const file of readdirSync(SOURCE, { recursive: true, encoding: "utf8" })) {
    if (!file.endsWith(".vue")) continue;
    const template = parse(readFileSync(join(SOURCE, file), "utf8")).descriptor.template;
    const visit = (node: Node) => {
      if (node.type === ELEMENT && ["Workbench", "UiSidePanel"].includes(node.tag!) && hasSideSlot(node)) {
        found.push({ file, declared: declares(node) });
      }
      node.children?.forEach(visit);
    };
    if (template?.ast) visit(template.ast as unknown as Node);
  }
  return found;
}

describe("a reader's side column", () => {
  it("is declared wherever one is given, so the text does not move when it comes and goes", () => {
    const readers = readersWithSideColumn();
    expect(readers.length).toBeGreaterThan(0);
    expect(readers.filter((reader) => !reader.declared)).toEqual([]);
  });
});
