import { describe, expect, it } from "vitest";
import { fixLayout, layoutProblems, undefinedVariables } from "../../../scripts/sfc-layout.mjs";

const component = (script: string) =>
  `<script setup lang="ts">\n${script}\n</script>\n\n<template><div /></template>\n`;

describe("<script setup> layout check", () => {
  it("accepts the fixed section order", () => {
    const source = component(`import { computed, onMounted, ref, watch } from "vue";
import { useExampleStore } from "../stores/example";

type Mode = "a" | "b";

const props = defineProps<{ mode: Mode }>();
const emit = defineEmits<{ change: [] }>();

const store = useExampleStore();
const count = ref(0);
const doubled = computed(() => count.value * 2);

function increment(): void {
  count.value += 1;
  emit("change");
}

watch(() => props.mode, increment);
onMounted(() => store.load());
defineExpose({ increment, doubled });`);
    expect(layoutProblems(source)).toEqual([]);
  });

  it("reports lifecycle hooks and computed values placed out of order", () => {
    const source = component(`import { computed, onMounted, ref } from "vue";
const count = ref(0);
onMounted(() => undefined);
const doubled = computed(() => count.value * 2);`);
    expect(layoutProblems(source)).toEqual([
      "computed after lifecycle: const doubled = computed(() => count.value * 2);",
    ]);
  });

  it("keeps a composable that takes local state after that state, so the fix cannot break declare-before-use", () => {
    const source = component(`import { ref } from "vue";
import { useFocusTrap } from "../composables/useFocusTrap";
function close(): void {}
const dialog = ref<HTMLElement | null>(null);
useFocusTrap(dialog, { onEscape: close });
const open = ref(false);`);
    const fixed = fixLayout(source);
    expect(layoutProblems(fixed)).toEqual([]);
    const script = fixed.slice(fixed.indexOf("import"), fixed.indexOf("</script>"));
    expect(script.indexOf("const dialog")).toBeLessThan(script.indexOf("useFocusTrap(dialog"));
    expect(script.indexOf("useFocusTrap(dialog")).toBeLessThan(script.indexOf("function close"));
  });

  it("moves leading comments with their statement and leaves ordered files unchanged", () => {
    const ordered = component(`import { ref } from "vue";
// Why this state exists.
const value = ref(1);`);
    expect(fixLayout(ordered)).toBe(ordered);
    const misplaced = component(`import { onMounted, ref } from "vue";
onMounted(() => undefined);
// Why this state exists.
const value = ref(1);`);
    const fixed = fixLayout(misplaced);
    expect(fixed).toContain("// Why this state exists.\nconst value = ref(1);");
    expect(fixed.indexOf("const value")).toBeLessThan(fixed.indexOf("onMounted("));
  });
});

describe("undefined CSS variables", () => {
  const problems = (...sources: string[]) =>
    undefinedVariables(sources.map((source, index) => ({ path: `${index}.vue`, source })));

  it("names the file, the line and the variable", () => {
    expect(problems(":root {\n  --space-4: 16px;\n}", ".a {\n  gap: var(--space-5) var(--space-4);\n}")).toEqual([
      "1.vue:2 uses undefined --space-5",
    ]);
  });

  it("knows a variable declared in another file, a style binding or by setProperty", () => {
    const uses = ".a { width: var(--one); height: var( --two ); top: var(--three); }";
    expect(
      problems(uses, ".b { --one: 1px; }", `:style="{ '--two': size }"`, `style.setProperty("--three", x)`),
    ).toEqual([]);
  });

  it("leaves out a use with a fallback, which declares nothing either, and a name built in a template", () => {
    expect(problems("a { top: var(--one, 2px); }", "`var(--tone-${n})`")).toEqual([]);
    expect(problems("a { top: var(--one, 2px); left: var(--one); }")).toEqual(["0.vue:1 uses undefined --one"]);
  });

  it("finds nothing in no files", () => {
    expect(problems()).toEqual([]);
  });
});
