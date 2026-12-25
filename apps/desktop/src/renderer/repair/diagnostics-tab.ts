import { diagnosticsMessages } from "@work-intelligence/desktop-core/shell/diagnostics-i18n";
import type { ViewContext } from "./context.js";
import { button, element } from "./dom.js";
import { pageBar } from "./page-bar.js";

export function diagnosticsPanel(ctx: ViewContext): Node[] {
  const { state, messages } = ctx;
  const text = diagnosticsMessages(state.locale);
  const action = state.actions.find((entry) => entry.id === "export-diagnostics");
  return [
    pageBar(messages.tabLabels.diagnostics, messages.moreActions, [
      button(
        messages.actionExport,
        "export-diagnostics",
        (action?.enabled ?? true) && !ctx.busy,
        () => ctx.act.perform("export-diagnostics"),
        true,
      ),
    ]),
    element("p", { className: "intro", text: text.tabIntro }),
  ];
}
