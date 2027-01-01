import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { effectScope, nextTick, ref } from "vue";
import { useProjectChip } from "../../../apps/web/src/composables/useProjectChip.js";
import { useAppearance } from "../../../apps/web/src/composables/useAppearance.js";
import { confirmAction, useConfirmState } from "../../../apps/web/src/composables/useConfirm.js";
import { useProjectsStore } from "../../../apps/web/src/stores/projects.js";
import { usePreferencesStore } from "../../../apps/web/src/stores/preferences.js";
import { loadCatalog, locale } from "../../../apps/web/src/i18n/index.js";
import { createStoreHarness } from "../helpers/store-harness.js";
import { stubWindow } from "../helpers/fake-window.js";
import { eventually } from "../../helpers/eventually.js";

let harness: ReturnType<typeof createStoreHarness>;

beforeEach(() => {
  harness = createStoreHarness();
});

afterEach(async () => {
  locale.value = "zh-TW";
  await harness.cleanup();
});

describe("useProjectChip", () => {
  it("names the selected project, keeps the id of one no longer listed and shows none without a selection", async () => {
    harness.setResponder(() => [{ id: "p-1", name: "Orchard" }]);
    await useProjectsStore().loadProjects();
    const id = ref("");
    const chip = effectScope().run(() => useProjectChip(id))!;
    expect(chip.value).toBeUndefined();
    id.value = "p-1";
    expect(chip.value).toMatchObject({ key: "project", label: expect.stringMatching(/Orchard$/) });
    id.value = "p-9";
    expect(chip.value).toMatchObject({ label: expect.stringMatching(/p-9$/) });
  });
});

describe("useAppearance", () => {
  it("tags the document with the language in use and follows it", async () => {
    const dom = stubWindow();
    const preferences = usePreferencesStore();
    await loadCatalog("en-US");
    preferences.locale = "zh-TW";
    const scope = effectScope();
    scope.run(() => useAppearance());
    expect(dom.document.documentElement.lang).toBe("zh-TW");
    preferences.locale = "en-US";
    await eventually(() => expect(locale.value).toBe("en-US"));
    await nextTick();
    expect(dom.document.documentElement.lang).toBe("en-US");
    scope.stop();
  });
});

describe("useConfirm", () => {
  it("shows one question at a time and resolves it with the answer", async () => {
    const first = confirmAction({ title: "First" });
    const second = confirmAction({ title: "Second" });
    const { pending, settle } = useConfirmState();
    expect(await first).toBe(false);
    expect(pending.value?.title).toBe("Second");
    settle(true);
    expect(await second).toBe(true);
    expect(pending.value).toBeNull();
  });
});
