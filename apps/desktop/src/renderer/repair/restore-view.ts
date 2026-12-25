import type {
  RepairApi,
  RestoreBackupView,
  RestoreListResult,
  RestorePickResult,
  RestoreRunResult,
  RestoreToLocalResult,
} from "@work-intelligence/desktop-core";
import { formatMessage } from "@work-intelligence/desktop-core/shell/i18n";
import {
  formatBackupSize,
  pickFailureText,
  runFailureText,
  runSuccessText,
  type RestoreMessages,
} from "@work-intelligence/desktop-core/shell/restore-i18n";
import { actions, button, element, hint, path, section } from "./dom.js";
import { iconButton, type MenuAction } from "./page-bar.js";

type ListedOk = Extract<RestoreListResult, { ok: true }>;
type ListState =
  | { readonly kind: "idle" }
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly result: ListedOk }
  | { readonly kind: "failed" };

let listState: ListState = { kind: "idle" };
let picked: RestoreBackupView | null = null;
let answer: { readonly text: string; readonly ok: boolean } | null = null;
/** The backup whose restore was refused for its location: its id still holds, and the answer offers the way out. */
let blocked: RestoreBackupView | null = null;
let working = false;
let comparing = false;

export function setRestoreComparing(active: boolean): void {
  comparing = active;
}
/** The backup being restored: only its row says so. */
let running: RestoreBackupView | null = null;

export interface RestoreViewHost {
  readonly api: RepairApi;
  readonly text: RestoreMessages;
  readonly locale: string;
  readonly pageBusy: boolean;
  readonly rerender: () => void;
  readonly refresh: () => void;
}

async function load(host: RestoreViewHost): Promise<void> {
  listState = { kind: "loading" };
  host.rerender();
  const result = await host.api.restoreList().catch((): RestoreListResult => ({ ok: false, reason: "failed" }));
  listState = result.ok ? { kind: "ready", result } : { kind: "failed" };
  host.rerender();
}

async function choose(host: RestoreViewHost): Promise<void> {
  if (working) return;
  working = true;
  answer = null;
  blocked = null;
  host.rerender();
  const result = await host.api.restorePick().catch((): RestorePickResult => ({ ok: false, reason: "failed" }));
  working = false;
  if (result.ok) {
    picked = result.backup;
  } else if (result.reason !== "cancelled") {
    picked = null;
    answer = { text: pickFailureText(host.text, result), ok: false };
  }
  host.rerender();
}

async function restore(host: RestoreViewHost, backup: RestoreBackupView): Promise<void> {
  if (working || backup.backupId === undefined) return;
  working = true;
  running = backup;
  answer = null;
  blocked = null;
  host.rerender();
  const result = await host.api
    .restoreRun(backup.backupId)
    .catch((): RestoreRunResult => ({ ok: false, reason: "failed", dataIntact: true, backendRunning: true }));
  working = false;
  running = null;
  if (result.ok) answer = { text: runSuccessText(host.text, result), ok: true };
  else {
    answer = {
      text: runFailureText(host.text, {
        ...result,
        dataIntact: result.dataIntact ?? true,
        backendRunning: result.backendRunning ?? true,
      }),
      ok: false,
    };
  }
  if (!result.ok && result.reason === "migration-blocked-by-storage") {
    // The id was given back, and listing again would end it: the list stays, for the way out to use the id.
    blocked = backup;
    host.refresh();
    host.rerender();
    return;
  }
  await listAgain(host);
}

/** The one-time ids are spent or stale. */
async function listAgain(host: RestoreViewHost): Promise<void> {
  picked = null;
  host.refresh();
  await load(host);
}

/** 「複製到本機資料夾後更新」 for a backup: the same backup, restored to a new local database the App then uses. */
async function restoreToLocal(host: RestoreViewHost, backup: RestoreBackupView): Promise<void> {
  if (working || backup.backupId === undefined) return;
  working = true;
  answer = null;
  blocked = null;
  host.rerender();
  const result = await host.api
    .restoreToLocal(backup.backupId)
    .catch((): RestoreToLocalResult => ({ ok: false, message: host.text.failed }));
  working = false;
  answer = { text: result.message ?? host.text.failed, ok: result.ok };
  await listAgain(host);
}

function when(host: RestoreViewHost, backup: RestoreBackupView): string {
  if (backup.createdAt === null) return host.text.unknownTime;
  const date = new Date(backup.createdAt);
  return Number.isNaN(date.getTime())
    ? host.text.unknownTime
    : new Intl.DateTimeFormat(host.locale, { dateStyle: "medium", timeStyle: "short" }).format(date);
}

function backupItem(host: RestoreViewHost, backup: RestoreBackupView, id: string): HTMLElement {
  const { text } = host;
  const details = [text.labels[backup.label], formatBackupSize(backup.bytes)];
  if (backup.schemaVersion !== null && backup.projects !== null && backup.sessions !== null) {
    const content = formatMessage(text.factContent, {
      projects: String(backup.projects),
      sessions: String(backup.sessions),
    });
    details.push(content, formatMessage(text.factVersion, { version: String(backup.schemaVersion) }));
  }
  const parts: Node[] = [
    element("strong", { text: when(host, backup) }),
    hint(details.join(" · "), "div"),
    path(backup.fileName),
  ];
  if (backup.problem !== null) {
    const reason = element("p", { className: "warning-text", text: text.problems[backup.problem] });
    reason.dataset.id = `${id}-problem`;
    parts.push(reason);
  } else {
    parts.push(
      button(
        running !== null && running.backupId === backup.backupId && !comparing ? text.restoring : text.restore,
        `${id}-run`,
        !working && !host.pageBusy && backup.backupId !== undefined,
        () => void restore(host, backup),
      ),
    );
  }
  const item = element("li", { className: "candidate backup" }, parts);
  item.dataset.id = id;
  return item;
}

function canChoose(host: RestoreViewHost): boolean {
  return !working && !host.pageBusy && !(listState.kind === "ready" && listState.result.noDatabase === true);
}

function canReload(): boolean {
  return !working && listState.kind !== "loading";
}

export function restoreButtons(host: RestoreViewHost): HTMLButtonElement[] {
  const { text } = host;
  return [
    iconButton(text.refresh, "restore-refresh", "refresh", canReload(), () => void load(host)),
    button(text.chooseFile, "restore-choose", canChoose(host), () => void choose(host)),
  ];
}

/** The same two actions where the page's bar has another main action. */
export function restoreMenuActions(host: RestoreViewHost): MenuAction[] {
  const { text } = host;
  return [
    {
      label: text.chooseFile,
      id: "restore-choose",
      icon: "restore",
      enabled: canChoose(host),
      onClick: () => void choose(host),
    },
    {
      label: text.refresh,
      id: "restore-refresh",
      icon: "refresh",
      enabled: canReload(),
      onClick: () => void load(host),
    },
  ];
}

/** The card. The first draw asks main for the list; later draws use what is held here. */
export function restoreSection(host: RestoreViewHost): HTMLElement {
  const { text } = host;
  if (listState.kind === "idle") queueMicrotask(() => void load(host));
  const body: Node[] = [hint(text.intro)];
  const ready = listState.kind === "ready" ? listState.result : null;
  if (ready?.agentsRunning) {
    const warning = element("p", { className: "warning-text", text: text.agentsRunning });
    warning.dataset.id = "restore-agents";
    body.push(warning);
  }
  if (comparing) {
    const line = hint(text.comparing);
    line.dataset.id = "restore-comparing";
    line.setAttribute("role", "status");
    body.push(
      line,
      actions(button(text.cancelButton, "restore-cancel-compare", true, () => void host.api.restoreCancelCompare())),
    );
  }
  if (answer) {
    const line = element("p", { className: answer.ok ? "success-text" : "warning-text", text: answer.text });
    line.dataset.id = "restore-answer";
    line.setAttribute("role", "status");
    body.push(line);
    const offered = blocked;
    if (offered) {
      const enabled = !working && !host.pageBusy;
      body.push(
        actions(button(text.toLocal, "restore-to-local", enabled, () => void restoreToLocal(host, offered), true)),
      );
    }
  }
  if (picked) {
    const list = element("ul", { className: "list" });
    list.append(backupItem(host, picked, "restore-picked"));
    body.push(list);
  }
  if (listState.kind === "loading" || listState.kind === "idle") body.push(hint(text.loading));
  else if (listState.kind === "failed") body.push(element("p", { className: "warning-text", text: text.listFailed }));
  else if (ready) {
    if (ready.noDatabase) body.push(hint(text.noDatabase));
    else {
      if (!ready.directoryReadable) body.push(hint(text.folderUnreadable));
      else if (ready.backups.length === 0) body.push(hint(text.noBackups));
      if (ready.backups.length > 0) {
        const list = element("ul", { className: "list" });
        ready.backups.forEach((backup, index) => list.append(backupItem(host, backup, `restore-item-${index}`)));
        body.push(element("h3", { text: text.listHeading }), list);
      }
    }
  }
  const card = section(text.heading, ...body);
  card.id = "restore-section";
  return card;
}
