import { vi } from "vitest";

/** An element as the keyboard code asks about it: which of the selectors it is inside, and whether focus reached it. */
export class FakeElement {
  readonly focus = vi.fn();
  readonly scrollTo = vi.fn();
  isConnected = true;
  clientWidth = 0;

  constructor(
    private readonly inside: readonly string[] = [],
    private readonly found: Record<string, FakeElement | null> = {},
  ) {}

  closest(selector: string): FakeElement | null {
    if (selector in this.found) return this.found[selector]!;
    return this.inside.some((part) => selector.includes(part)) ? this : null;
  }

  querySelector(selector: string): FakeElement | null {
    return this.found[selector] ?? null;
  }
}

/** Stubs `window` and `document` with just the parts these composables touch; `press` sends a keydown. */
export function stubWindow(options: { wide?: boolean; search?: string } = {}) {
  const listeners = new Set<(event: unknown) => void>();
  const body = new FakeElement();
  const documentStub = {
    body: Object.assign(body, { classList: { contains: vi.fn(() => false) } }),
    documentElement: { lang: "" },
    activeElement: body as unknown,
    querySelector: vi.fn((_selector: string): unknown => null),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  };
  vi.stubGlobal("HTMLElement", FakeElement);
  vi.stubGlobal("document", documentStub);
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => run());
  vi.stubGlobal("window", {
    location: { search: options.search ?? "" },
    setTimeout: (run: () => void, ms?: number) => setTimeout(run, ms),
    clearTimeout: (handle: ReturnType<typeof setTimeout>) => clearTimeout(handle),
    addEventListener: (_type: string, listener: (event: unknown) => void) => listeners.add(listener),
    removeEventListener: (_type: string, listener: (event: unknown) => void) => listeners.delete(listener),
    matchMedia: () => ({
      matches: options.wide ?? true,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }),
  });

  return {
    document: documentStub,
    listenerCount: () => listeners.size,
    press(key: string, init: { target?: unknown; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean } = {}) {
      const event = {
        key,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        defaultPrevented: false,
        target: body as unknown,
        preventDefault: vi.fn(),
        stopPropagation: vi.fn(),
        ...init,
      };
      for (const listener of listeners) listener(event);
      return event;
    },
  };
}
