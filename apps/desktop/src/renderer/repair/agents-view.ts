import type {
  AgentCardView,
  AgentsActionResult,
  AgentsKeptUnit,
  AgentsPreview,
  AgentsState,
  RepairApi,
  SetupAgentId,
} from "@work-intelligence/desktop-core";
// The renderer bundle may only take values from browser-safe subpaths; the package root pulls in Node modules.
import { canApplyPreview, hasUndiffableFile, isFileOpen } from "@work-intelligence/desktop-core/shell/agents-state";
import { agentRemoveMessages, agentsResultMessage } from "@work-intelligence/desktop-core/shell/agent-remove-i18n";
import { formatMessage, shellMessages } from "@work-intelligence/desktop-core/shell/i18n";
import { setupMessages, type SetupMessages } from "@work-intelligence/desktop-core/shell/setup-i18n";
import { label, type Tone } from "./badge.js";
import { captureFocus, restoreSnapshot } from "./focus.js";
import { actions, button, cardBody, checkbox, element, facts, hint, path, section, setLanguage } from "./dom.js";
import { pageBar, type MenuAction } from "./page-bar.js";

const REFRESH_MS = 5000;

function resultText(state: AgentsState): string | undefined {
  return agentsResultMessage(state.result, state.locale);
}

function selfTestText(state: AgentsState, text: SetupMessages): string {
  const { selfTest } = state;
  if (selfTest.outcome === "ok") return formatMessage(text.agentsSelfTestOk, { ms: String(selfTest.elapsedMs ?? 0) });
  if (selfTest.outcome === "failed") return formatMessage(text.agentsSelfTestFailed, { code: selfTest.code ?? "?" });
  return text.agentsSelfTestNotRun;
}

function stateTone(state: AgentCardView["state"]): Tone {
  if (state === "observed-connected") return "success";
  if (state === "conflict" || state === "runtime-incompatible") return "danger";
  if (state === "not-configured" || state === "externally-managed") return "neutral";
  return "attention";
}

function hookText(card: AgentCardView, text: SetupMessages): string {
  if (card.hookState === undefined) return text.agentOwners[card.hooks];
  if (card.hookState === "installed") return text.agentHookInstalled[card.hookSource ?? "checkout"];
  return text.agentHookNotInstalled[card.hookState];
}

function agentCard(
  card: AgentCardView,
  text: SetupMessages,
  controls: {
    readonly busy: boolean;
    readonly selected: boolean;
    readonly select: (card: AgentCardView, selected: boolean) => void;
    readonly useDatabase: (card: AgentCardView) => void;
  },
): HTMLElement {
  const rows: [string, Node | string][] = [
    [text.agentsMcp, text.agentOwners[card.mcp]],
    [text.agentsHooks, hookText(card, text)],
  ];
  if (card.checkoutDisplay) rows.push([text.agentsCheckout, path(card.checkoutDisplay)]);
  const node = section(
    [text.agentNames[card.id], label(text.agentStates[card.state], stateTone(card.state))],
    facts(...rows),
  );
  node.classList.add("agent");
  node.dataset.agent = card.id;
  const body = cardBody(node);
  body.append(
    checkbox(text.agentsSelect, `select-${card.id}`, controls.selected, !controls.busy, (checked) =>
      controls.select(card, checked),
    ),
  );
  if (card.keptUnits) {
    body.append(hint(formatMessage(text.agentsCardKept, { units: card.keptUnits.join(text.agentsUnitSeparator) })));
  }
  if (!card.detected) body.append(hint(text.agentsNotDetected));
  if (card.claudeFolder) {
    const { display, fromEnvironment } = card.claudeFolder;
    const message = fromEnvironment ? text.agentsClaudeFolderFromEnvironment : text.agentsClaudeFolder;
    body.append(hint(formatMessage(message, { path: display })));
  }
  if (card.checkoutMissing) body.append(hint(text.agentsCheckoutMissing));
  if (card.adoptable) body.append(hint(text.agentsAdoptHint));
  if (card.adoptable && card.hookState === "installed" && card.hookSource === "checkout") {
    body.append(hint(text.agentsHookCheckoutNote));
  }
  if (card.duplicateOldHook) body.append(hint(text.agentsDuplicateOldHook));
  if (card.projectHooksNote) body.append(hint(text.agentsProjectHooksNote));
  if (card.pluginHooksDuplicate) body.append(hint(text.agentsPluginHooksDuplicate));
  if (card.movedNotice) body.append(hint(card.movedNotice));
  if (card.notAdoptableReason) body.append(hint(`${text.agentsNotAdoptable}${card.notAdoptableReason}`));
  if (card.otherDatabase) {
    const message = card.otherDatabase.fromCheckoutDefault ? text.agentsOtherDatabaseDefault : text.agentsOtherDatabase;
    body.append(
      hint(formatMessage(message, { path: card.otherDatabase.display })),
      actions(
        button(text.agentsUseOtherDatabase, `use-database-${card.id}`, !controls.busy, () =>
          controls.useDatabase(card),
        ),
      ),
      hint(text.agentsKeepCheckout),
    );
  }
  return node;
}

/** The units left alone, each with its reasons. */
function keptList(kept: readonly AgentsKeptUnit[], heading: string): HTMLElement {
  return element("div", { className: "error" }, [
    element("strong", { text: heading }),
    element(
      "ul",
      { className: "list" },
      kept.flatMap((unit) => unit.reasons.map((reason) => element("li", { text: `${unit.label} — ${reason}` }))),
    ),
  ]);
}

interface PreviewControls {
  readonly busy: boolean;
  /** Which files the user opened or closed, by path; a file not listed follows the default. */
  readonly chosen: Map<string, boolean>;
  readonly acknowledged: boolean;
  /** An Agent has a hand-written registration the App can take over, so a refused plain preview can point at that. */
  readonly adoptInstead: boolean;
  readonly acknowledge: (value: boolean) => void;
}

function previewBlock(
  preview: AgentsPreview,
  text: SetupMessages,
  locale: AgentsState["locale"],
  controls: PreviewControls,
) {
  const { busy, chosen, acknowledged } = controls;
  const shell = shellMessages(locale);
  const removal = agentRemoveMessages(locale);
  const removing = preview.mode === "uninstall";
  const content: Node[] = [];
  if (removing) content.push(hint(removal.agentsRemoveHint));
  if (preview.files.length === 0 && preview.conflicts.length === 0) {
    const upToDate = removing ? removal.agentsRemoveNothing : text.agentsNoChanges;
    content.push(hint(preview.kept.length > 0 || preview.notes ? text.agentsNothingToWrite : upToDate));
  }
  if (preview.notes) {
    content.push(
      element(
        "ul",
        { className: "list" },
        preview.notes.map((line) => element("li", { text: line })),
      ),
    );
  }
  if (controls.adoptInstead && !preview.adopt && !removing && preview.conflicts.length + preview.kept.length > 0) {
    content.push(hint(text.agentsAdoptInstead));
  }
  if (preview.conflicts.length > 0) {
    content.push(
      element("div", { className: "error" }, [
        element("strong", { text: text.agentsConflicts }),
        element(
          "ul",
          { className: "list" },
          preview.conflicts.map((line) => element("li", { text: line })),
        ),
      ]),
    );
  }
  if (preview.kept.length > 0) content.push(keptList(preview.kept, text.agentsKept));
  for (const [index, file] of preview.files.entries()) {
    const lines = element("pre", { className: "diff" });
    for (const hunk of file.hunks) {
      lines.append(element("span", { className: "diff-hunk", text: `@@ -${hunk.oldStart} +${hunk.newStart} @@\n` }));
      for (const line of hunk.lines) {
        const sign = line.type === "add" ? "+" : line.type === "remove" ? "-" : line.type === "note" ? "!" : " ";
        lines.append(element("span", { className: `diff-${line.type}`, text: `${sign} ${line.text}\n` }));
      }
    }
    const details = element("details", { className: "file" }, [
      element("summary", {}, [
        label(text.agentsChange[file.change], file.change === "delete" ? "danger" : "neutral"),
        " ",
        path(file.display),
        " ",
        element("span", { className: "hint", text: file.label }),
      ]),
      file.tooLarge ? hint(shell.agentsTooLargeNote) : lines,
    ]);
    // The first file opens by itself; after that the user's choice stays through every refresh.
    details.open = isFileOpen(chosen, file.display, index);
    details.addEventListener("toggle", () => chosen.set(file.display, details.open));
    content.push(details);
  }
  if (hasUndiffableFile(preview)) {
    content.push(checkbox(shell.agentsAckUndiffable, "ack-undiffable", acknowledged, !busy, controls.acknowledge));
  }
  const block = section(removing ? removal.agentsRemovePreviewHeading : text.agentsPreviewHeading, ...content);
  block.id = "agents-preview";
  return block;
}

export function mountAgents(app: HTMLElement, say: (text: string) => void, api: RepairApi): { refresh(): void } {
  let current: AgentsState | undefined;
  let working = false;
  // What belongs to the preview on screen; a new preview starts clean.
  let previewId: string | undefined;
  let chosen = new Map<string, boolean>();
  let acknowledged = false;
  let drawn: string | undefined;
  // The Agents the next preview sets up; until the user chooses, the ones found on this computer (both when none is).
  let selection: Set<SetupAgentId> | undefined;

  function selectedAgents(state: AgentsState): SetupAgentId[] {
    selection ??= new Set(
      state.cards.some((card) => card.detected)
        ? state.cards.filter((card) => card.detected).map((card) => card.id)
        : state.cards.map((card) => card.id),
    );
    return state.cards.map((card) => card.id).filter((id) => selection?.has(id));
  }

  async function act(task: () => Promise<AgentsActionResult>): Promise<void> {
    if (!current || working) return;
    const text = setupMessages(current.locale);
    working = true;
    say(text.agentsBusy);
    render(current);
    try {
      const result = await task();
      if (result.state) current = result.state;
      say(result.ok ? (resultText(current) ?? "") : (resultText(current) ?? text.setupFailed));
    } catch {
      say(text.setupFailed);
    } finally {
      working = false;
      await refresh();
    }
  }

  /** Two buttons at most: a plan on screen is applied or discarded, otherwise the next plan is drawn up. The rest is in the menu. */
  function bar(state: AgentsState, text: SetupMessages, busy: boolean, agents: readonly SetupAgentId[]): HTMLElement {
    const removal = agentRemoveMessages(state.locale);
    const { moreActions, tabLabels } = shellMessages(state.locale);
    const { preview } = state;
    const adoptable = state.cards.some((card) => card.adoptable);
    const canPreview = !busy && state.launcherReady && agents.length > 0;
    const previewPlan = (adopt: boolean) => () => void act(() => api.agentsPreview(adopt, agents));
    const plan: MenuAction = {
      label: text.agentsPreview,
      id: "preview",
      icon: "preview",
      enabled: canPreview,
      onClick: previewPlan(false),
    };
    const adopt: MenuAction = {
      label: text.agentsPreviewAdopt,
      id: "preview-adopt",
      icon: "preview",
      enabled: canPreview,
      onClick: previewPlan(true),
    };
    const main = adoptable ? adopt : plan;
    const more: MenuAction[] = [
      ...(preview ? [main] : []),
      ...(adoptable ? [plan] : []),
      {
        label: text.agentsSelfTest,
        id: "self-test",
        icon: "check",
        enabled: !busy && state.launcherReady,
        onClick: () => void act(() => api.agentsSelfTest()),
      },
      {
        label: text.agentsUndo,
        id: "undo",
        icon: "undo",
        enabled: !busy && state.undoAvailable,
        onClick: () => void act(() => api.agentsUndo()),
      },
      {
        label: removal.agentsRemove,
        id: "remove",
        icon: "remove",
        enabled: !busy,
        onClick: () => void act(() => api.agentsRemovePreview()),
        danger: true,
      },
    ];
    const buttons = preview
      ? [
          button(text.agentsDiscard, "discard", !busy, () => void act(() => api.agentsDiscard())),
          button(
            preview.mode === "uninstall" ? removal.agentsRemoveApply : text.agentsApply,
            "apply",
            !busy && canApplyPreview(preview, acknowledged),
            () => void act(() => api.agentsApply(preview.id, acknowledged)),
            true,
          ),
        ]
      : [button(main.label, main.id, main.enabled, main.onClick, true)];
    return pageBar(tabLabels.agent, moreActions, buttons, more);
  }

  function render(state: AgentsState): void {
    const opened = state.preview !== null && state.preview.id !== previewId;
    if (state.preview?.id !== previewId) {
      previewId = state.preview?.id;
      chosen = new Map();
      acknowledged = false;
    }
    // The page polls; the same state draws the same page, so leave it alone (an opened diff keeps its scroll).
    const chosenAgents = selectedAgents(state);
    const key = JSON.stringify([state, working, acknowledged, chosenAgents]);
    if (key === drawn) return;
    drawn = key;
    const text = setupMessages(state.locale);
    const focus = captureFocus(app);
    setLanguage(state.locale);
    const busy = state.busy || working;
    const blocks: Node[] = [bar(state, text, busy, chosenAgents)];
    const outcome = resultText(state);
    if (outcome) blocks.push(element("p", { className: "result", text: outcome }));
    const last = state.result;
    if ((last?.kind === "applied" || last?.kind === "removed") && last.kept.length > 0) {
      blocks.push(keptList(last.kept, text.agentsKept));
    }
    if (state.preview) {
      blocks.push(
        previewBlock(state.preview, text, state.locale, {
          busy,
          chosen,
          acknowledged,
          adoptInstead: state.cards.some((card) => card.adoptable),
          acknowledge: (value) => {
            acknowledged = value;
            render(state);
          },
        }),
      );
    }
    blocks.push(element("p", { className: "intro", text: text.agentsIntro }));
    if (!state.launcherReady) blocks.push(hint(text.agentsLauncherNotReady));
    blocks.push(
      ...state.cards.map((card) =>
        agentCard(card, text, {
          busy,
          selected: chosenAgents.includes(card.id),
          select: (picked, value) => {
            if (value) selection?.add(picked.id);
            else selection?.delete(picked.id);
            render(state);
          },
          useDatabase: (chosen) => void act(() => api.agentsUseCheckoutDatabase(chosen.id)),
        }),
      ),
    );
    blocks.push(section(text.agentsSelfTest, hint(selfTestText(state, text))));
    app.replaceChildren(...blocks);
    app.setAttribute("aria-busy", busy ? "true" : "false");
    restoreSnapshot(app, focus);
    if (opened) app.querySelector("#agents-preview")?.scrollIntoView();
  }

  async function refresh(): Promise<void> {
    try {
      current = await api.agentsGetState();
      if (!working) render(current);
    } catch {
      say("…");
    }
  }

  void refresh();
  setInterval(() => {
    // Another tab is open: this view is out of the page (its state stays here) and does not poll until it is back.
    if (!app.isConnected) return;
    // A preview stays as it was shown; re-reading while it is open would not change the plan, only the cards.
    if (!working) void refresh();
  }, REFRESH_MS);
  return {
    refresh: () => {
      if (!working) void refresh();
    },
  };
}
