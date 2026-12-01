import type { Environment } from "vitest/runtime";

/** A DOM-free environment whose only job is to compile `.vue` files with their client render function instead of `ssrRender`. */
export default {
  name: "client-render",
  viteEnvironment: "client",
  setup() {
    return { teardown() {} };
  },
} satisfies Environment;
