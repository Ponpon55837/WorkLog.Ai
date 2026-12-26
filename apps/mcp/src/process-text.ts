import type { DisplayLanguage } from "../../../plugins/work-intelligence/scripts/display-language.mjs";

/** Codes, file names and command names are passed in or written as they are in every language. */
interface Params {
  runtimeStateUnwritable: void;
  leaseUnwritable: { failure: string; errorCode?: string };
  observationUnwritable: void;
  transportFailed: void;
  databaseUnopenable: void;
  launcherUpdated: void;
  buildSwitches: void;
  reconnectAfterSchema: void;
  reconnectBeforeWrite: void;
  reconnectAfterUpdate: void;
}

/** What the MCP server process says about itself, one entry per language. */
export const PROCESS_TEXT: { [K in keyof Params]: Record<DisplayLanguage, (params: Params[K]) => string> } = {
  runtimeStateUnwritable: {
    "zh-TW": () => "Work Intelligence MCP runtime 狀態無法寫入；本次連線仍會回報本機建置狀態。",
    "en-US": () =>
      "Work Intelligence MCP cannot write its runtime state; this connection still reports the local build status.",
  },
  leaseUnwritable: {
    "zh-TW": ({ failure, errorCode }) =>
      `Work Intelligence MCP lease 無法寫入（${failure}${errorCode ? ` ${errorCode}` : ""}）；系統狀態可能看不到本次連線。`,
    "en-US": ({ failure, errorCode }) =>
      `Work Intelligence MCP cannot write its lease (${failure}${errorCode ? ` ${errorCode}` : ""}); the system status may not show this connection.`,
  },
  observationUnwritable: {
    "zh-TW": () => "Work Intelligence MCP 無法記錄 Agent 連線觀察；MCP 連線不受影響。",
    "en-US": () =>
      "Work Intelligence MCP cannot record the Agent connection observation; the MCP connection is not affected.",
  },
  transportFailed: {
    "zh-TW": () => "Work Intelligence MCP transport 無法啟動。",
    "en-US": () => "Work Intelligence MCP transport cannot start.",
  },
  databaseUnopenable: {
    "zh-TW": () => "Work Intelligence 資料庫無法開啟，請檢查資料庫檔案、目錄與權限。",
    "en-US": () =>
      "Work Intelligence cannot open the database; check the database file, its folder and the permissions.",
  },
  launcherUpdated: {
    "zh-TW": () => "Work Intelligence MCP launcher 已更新；請重新連線 MCP 一次，之後的建置更新會自動切換。",
    "en-US": () =>
      "The Work Intelligence MCP launcher was updated; reconnect MCP once, and later build updates switch automatically.",
  },
  buildSwitches: {
    "zh-TW": () => "磁碟上的 MCP 建置已更新；launcher 會在下一個請求前自動切換，不必重新連線。",
    "en-US": () =>
      "The MCP build on disk was updated; the launcher switches to it before the next request, with no reconnect.",
  },
  reconnectAfterSchema: {
    "zh-TW": () => "資料庫 schema 已更新，請重新連線 Work Intelligence MCP。",
    "en-US": () => "The database schema was updated; reconnect Work Intelligence MCP.",
  },
  reconnectBeforeWrite: {
    "zh-TW": () => "請重新連線 Work Intelligence MCP 後再寫入。",
    "en-US": () => "Reconnect Work Intelligence MCP before writing.",
  },
  reconnectAfterUpdate: {
    "zh-TW": () => "若剛更新過，請重新連線 Work Intelligence MCP。",
    "en-US": () => "If you have just updated, reconnect Work Intelligence MCP.",
  },
};
