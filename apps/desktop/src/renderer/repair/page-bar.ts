import { button, element, type ButtonVariant } from "./dom.js";
import { icon, type IconName } from "./icons.js";

export interface MenuAction {
  readonly label: string;
  readonly id: string;
  readonly icon: IconName;
  readonly enabled: boolean;
  readonly onClick: () => void;
  readonly danger?: boolean;
}

const MENU_ID = "page-menu";

export function iconButton(
  label: string,
  id: string,
  name: IconName,
  enabled: boolean,
  onClick: () => void,
): HTMLButtonElement {
  const node = button("", id, enabled, onClick, "icon");
  node.title = label;
  node.setAttribute("aria-label", label);
  node.append(icon(name));
  return node;
}

function menuItem(action: MenuAction, menu: HTMLElement): HTMLButtonElement {
  const variant: ButtonVariant = action.danger ? "menu-danger" : "menu";
  const node = button(
    "",
    action.id,
    action.enabled,
    () => {
      // Closed first, so the focus is back on the three dots before the action redraws the page.
      menu.hidePopover();
      action.onClick();
    },
    variant,
  );
  node.append(icon(action.icon), element("span", { text: action.label }));
  return node;
}

/** The page's title and its actions. It sticks to the top, above everything whose length can change. */
export function pageBar(
  title: string,
  moreLabel: string,
  actions: readonly Node[],
  more: readonly MenuAction[] = [],
): HTMLElement {
  const bar = element("header", { className: "page-bar" }, [
    element("h2", { className: "page-title", text: title }),
    ...actions,
  ]);
  if (more.length > 0) {
    const menu = element("div", { className: "page-menu" });
    menu.id = MENU_ID;
    menu.popover = "auto";
    menu.append(...more.map((action) => menuItem(action, menu)));
    const opener = iconButton(moreLabel, "page-more", "more", true, () => undefined);
    opener.popoverTargetElement = menu;
    bar.append(opener, menu);
  }
  return bar;
}
