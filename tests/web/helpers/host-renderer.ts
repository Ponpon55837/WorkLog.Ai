import { createRenderer, defineComponent, h, type RendererOptions } from "vue";

/** Enough of a DOM to mount a component whose UI kit is stubbed: plain nodes that keep their props and listeners. */
export type HostNode = {
  type: string;
  props: Record<string, unknown>;
  children: HostNode[];
  parent?: HostNode;
  text?: string;
};

export const hostRenderer = createRenderer<HostNode, HostNode>({
  patchProp(node, key, _previous, next) {
    node.props[key] = next;
  },
  insert(node, parent, anchor) {
    node.parent = parent;
    const index = anchor ? parent.children.indexOf(anchor) : -1;
    if (index < 0) parent.children.push(node);
    else parent.children.splice(index, 0, node);
  },
  remove(node) {
    const siblings = node.parent?.children;
    const index = siblings ? siblings.indexOf(node) : -1;
    if (siblings && index >= 0) siblings.splice(index, 1);
    node.parent = undefined;
  },
  createElement: (type) => ({ type, props: {}, children: [] }),
  createText: (text) => ({ type: "#text", props: {}, children: [], text }),
  createComment: (text) => ({ type: "#comment", props: {}, children: [], text }),
  setText(node, text) {
    node.text = text;
  },
  setElementText(node, text) {
    node.children = [{ type: "#text", props: {}, children: [], text }];
  },
  parentNode: (node) => node.parent ?? null,
  nextSibling(node) {
    const siblings = node.parent?.children ?? [];
    return siblings[siblings.indexOf(node) + 1] ?? null;
  },
} satisfies RendererOptions<HostNode, HostNode>);

export function descendants(node: HostNode): HostNode[] {
  return node.children.flatMap((child) => [child, ...descendants(child)]);
}

export function textOf(node: HostNode): string {
  return node.type === "#comment" ? "" : (node.text ?? node.children.map(textOf).join(""));
}

/** A UI kit component as one plain tag; a closed dialog renders nothing. For `vi.mock`, which imports it lazily. */
export function uiStub(tag: string, name: string) {
  return {
    default: defineComponent({
      name,
      inheritAttrs: false,
      setup: (_props, { attrs, slots }) => {
        return () => {
          if (name === "UiDialog" && !attrs["open"]) return null;
          return h(tag, attrs, [slots.default?.(), slots.footer?.()]);
        };
      },
    }),
  };
}
