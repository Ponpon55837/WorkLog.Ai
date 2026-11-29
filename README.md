# WorkLog.Ai

**English** | [繁體中文](README.zh-TW.md)

**Give AI coding agents verified experience, not just memory.**

Developer Work Intelligence for Codex and Claude Code. WorkLog.Ai keeps a local record of what changed in a project, why you chose an approach, and which checks passed or failed. When you return to a file or switch Agents, you can ask for the earlier decision and the evidence behind it.

[Download](#download-and-install) · [First Session](#save-your-first-session-in-three-steps) · [How it works](#how-it-works) · [Daily use](#daily-use) · [Your data and backups](#your-data-and-backups) · [Documentation](#documentation)

## Download and install

The Work Intelligence desktop App runs on Windows 11 (x64) and macOS. Download the file for your computer from [GitHub Releases](https://github.com/Ponpon55837/WorkLog.Ai/releases/latest).

| Your computer | File name ends with |
| --- | --- |
| Windows 11 (x64) | `win-x64-setup.exe` |
| Mac with Apple Silicon | `mac-arm64.dmg` |
| Mac with Intel | `mac-x64.dmg` |

The installers have no publisher signature. Windows SmartScreen or macOS Gatekeeper may show a warning. The release includes `SHA256SUMS.txt` for checking your download. [Installation and checksum instructions (Traditional Chinese)](docs/user-guide.md#桌面-app-檢查更新)

To update later, open the App’s **Settings** tab and select **Check for updates**. The App contacts GitHub only when you press that button.

## Save your first Session in three steps

1. **Choose a project.** Open the App and choose **Start with the defaults**, or **Keep using this data** if it finds an existing database. The Dashboard opens when setup finishes. Later, you can open it from the system tray with **Open Dashboard**. Under **Projects → Add project**, choose your folder and set it to **Tracked**. Only you can enable recording for a project.
2. **Connect an Agent.** On the desktop App’s **Agent** tab, choose Codex or Claude Code. Select **Preview changes**, review the files, then select **Apply changes** and **Test the connection**. Open a new Agent conversation in the tracked project.
3. **Save and check the result.** After completing a task, ask “Please save this work in WorkLog.Ai, including what we tested and what’s still open.” In the Dashboard, open **Work history** and select the new Session.

**What you should see.** The Session lists the outcome, the decisions, what was verified and what is still open. On the **Agent** tab, the card changes to **Connected** once the Agent has used a Work Intelligence tool.

[Agent setup and card states (Traditional Chinese)](docs/agent-setup.md) · [Troubleshooting (Traditional Chinese)](docs/troubleshooting.md)

## How it works

Work Intelligence keeps four kinds of record for each tracked project.

| Record | What it is |
| --- | --- |
| Session | One piece of work: its outcome, scope, decisions, verification results and open items. An Agent saves it when you ask. |
| Knowledge candidate | A lesson an Agent proposes from a Session, with that Session cited as its source. |
| Knowledge | A candidate that has been accepted. Agents can recall it in later work. |
| Knowledge pages | Per-project pages such as architecture and conventions, or common pitfalls. An Agent rewrites them from saved Sessions and cites the source of each paragraph. |

### What does the next task get from a Session?

Before editing a file, ask your Agent to look up earlier changes to it. When the next task touches the same file, the Agent can read the source Session to see what was tested and what still needs checking.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/en-US/experience-loop-dark.svg">
  <img src="docs/images/en-US/experience-loop-light.svg" alt="Save a Session, review a lesson as Knowledge, recall its source, and record what held up in later work.">
</picture>

### How does work pass from one Agent to another?

Codex can save that a report fix passed the UTC test and that the daylight-saving case is still open. Open Claude Code in the same tracked project and it can retrieve that Session through MCP, check the outstanding case and record the result.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/en-US/agent-handoff-dark.svg">
  <img src="docs/images/en-US/agent-handoff-light.svg" alt="Codex saves a project Session. Claude Code reads its decisions, verification and open items from the same local records.">
</picture>

### How does a lesson become Knowledge, and how is it kept correct?

A Session describes one change. If its lesson applies more broadly, an Agent can propose a Knowledge candidate that cites the source Session. On the **Work knowledge** page, check the evidence and choose **Accept**, **Edit and accept** or **Reject**. You can also explicitly ask an Agent to review pending items.

When a later Session changes the files an entry applies to, or reports that it no longer holds, the entry is flagged **Possibly stale** or **Needs review**. You can mark it **Still valid**, edit it or archive it. An Agent you ask to review it can also write a new entry that replaces it; the old entry is archived. Archiving deletes nothing, and each entry keeps its change history. [Knowledge review guide (Traditional Chinese)](docs/user-guide.md#工作知識)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/en-US/knowledge-lifecycle-dark.svg">
  <img src="docs/images/en-US/knowledge-lifecycle-light.svg" alt="A candidate cites a source Session and becomes Knowledge when accepted. When it is flagged as possibly stale or needing review, you can mark it still valid, replace it or archive it.">
</picture>

## Daily use

### Ask your Agent

| When you need to… | Ask your Agent |
| --- | --- |
| Understand a file before changing it | “Why did we convert timestamps in the report formatter? Show me the Session where we decided.” |
| Investigate a recurring failure | “Have we seen this time-zone test failure before? Which fix did we try, and what was the result?” |
| Prepare a weekly report | “Summarize this week’s completed work and link the source Sessions.” |
| Continue in another Agent | “Find the Session that Codex saved for the report fix. Which case still needs a test?” |

### In the Dashboard

| Page | What you do there |
| --- | --- |
| **Work overview** | See recent activity and the **Needs attention** list. |
| **Work history** | Search Sessions by keyword, project and completion date, then open one to read or edit it. Open items have their own list. |
| **Work knowledge** | Work through **Decisions to confirm** and **Candidates**, and read accepted **Knowledge** and **Knowledge pages**. |
| **Work reports** | Build a report for a day, week, month, quarter, year or custom range from saved Sessions. Download it as Markdown or JSON. |
| **Work graph** | **Graph** links Sessions, Knowledge and files. **Timeline** shows each project over time. **Hotspots** lists the files changed by the most Sessions. |
| **Usage** | Token and tool-call totals read from the Claude Code and Codex logs on this computer. |
| **Projects** | Add a project and set its status. **Data backup** holds backups, exports and imports. |
| **System status** | MCP connections, reclaimable database space, and your preferences for theme, language and editor. |

**Work overview** brings recent project activity and items needing attention into one view.

![Work overview in the local dashboard](docs/images/en-US/overview.png)

**Session details** shows the outcome of a change alongside its verification and supporting evidence. When tests passed but part of the work was not checked, the Session is marked **Partially verified** and lists what was not verified.

![A saved work record in Session details](docs/images/en-US/session-detail.png)

**Work knowledge** is where you review candidates and revisit accepted project Knowledge.

![The Work knowledge page in the dashboard](docs/images/en-US/work-knowledge.png)

### In the App window

| Tab | What you do there |
| --- | --- |
| **Status** | Check that the service and database are running. |
| **Agent** | Connect Codex or Claude Code. **Undo the last change** puts the Agent’s files back. |
| **Settings** | Language, port, **Start at login**, **Check for updates** and **Change the backup location…**. |
| **Data** | **Restore from backup**, **Maintain the database…** and **Check integrity**. |
| **Diagnostics** | Preview the report, then **Export diagnostics…**. Personal paths, auth codes and e-mail addresses are masked. The App does not upload the file. |

## Your data and backups

Only projects you explicitly set to **Tracked** are read and recorded. The dashboard connects to a service listening on `127.0.0.1`. Codex and Claude Code use a local MCP server to access the same SQLite database.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/en-US/local-privacy-dark.svg">
  <img src="docs/images/en-US/local-privacy-light.svg" alt="The dashboard, MCP server and SQLite records are local. The Agent host may send tool results to a remote model.">
</picture>

Your Agent host may send tool results to a remote model under its own policy. Backups and exports are **unencrypted**, so choose where you store and share them. [Security and vulnerability reporting](SECURITY.md) · [Backup and restore (Traditional Chinese)](docs/user-guide.md#換電腦與還原)

| When you want to… | Do this |
| --- | --- |
| Back up now | In the Dashboard, open **Projects → Data backup** and select **Back up now**. An automatic backup also runs once a day, and the latest 3 are kept by default. |
| Restore a backup | In the App window, open the **Data** tab and select **Restore from backup**. The App backs up the current data first. |
| Move to a new computer | Restore the backup there. If project folders recorded in the backup are not on that computer, the App asks where they are now. |
| Combine records from two computers | Use **Export project data (JSON)** on one and **Import project data (JSON)** on the other. The import shows a preview before anything is written. |
| Keep backups in another folder | On the **Settings** tab, select **Change the backup location…**. Existing backups stay where they are. |

## Common questions

<details>
<summary>Does my work record leave this computer?</summary>

Work Intelligence stores records in a local SQLite database, and its service listens on `127.0.0.1`. Your Agent host is separate: it may send tool results, including records it reads, to a remote model under its own policy.

</details>

<details>
<summary>Can an Agent start recording a project by itself?</summary>

No. A project is recorded only after you set it to **Tracked** on the **Projects** page. An Agent cannot change that status.

</details>

<details>
<summary>Is every conversation saved automatically?</summary>

No. A Session is saved when the Agent saves it, usually because you asked. Agent setup also adds a save reminder. If the Agent’s hooks are enabled, it prompts the Agent once when the Agent changed files in a tracked project and the turn ended without saving.

</details>

<details>
<summary>Which Agents are supported?</summary>

The **Agent** tab sets up Codex and Claude Code. Claude Desktop needs manual setup. See [Agent setup (Traditional Chinese)](docs/agent-setup.md).

</details>

<details>
<summary>Is there a Linux installer?</summary>

No. Releases include installers for Windows and macOS only. Command-line users can run the [standalone package (Traditional Chinese)](docs/standalone.md), which needs Node.js.

</details>

Something not working? See [Troubleshooting (Traditional Chinese)](docs/troubleshooting.md).

## For developers and command-line users

Working from a checkout: run `pnpm bootstrap`, then `pnpm start` to open the local dashboard. Prerequisites and test commands are in [CONTRIBUTING.md](CONTRIBUTING.md).

## Documentation

The guides below are in Traditional Chinese.

| Document | When to read it |
| --- | --- |
| [User guide](docs/user-guide.md) | You want every Dashboard page and App tab explained, including [Usage](docs/user-guide.md#用量), [Reports](docs/user-guide.md#報告與-knowledge) and the [Work graph](docs/user-guide.md#工作圖譜). |
| [Agent setup](docs/agent-setup.md) | An Agent card is not **Connected**, or you want to know what the App writes. |
| [Troubleshooting](docs/troubleshooting.md) | The App, the connection or an import shows an error. |
| [Standalone package](docs/standalone.md) · [Start at login](docs/service.md) | You run Work Intelligence from the command line. |
| [Architecture](docs/architecture.md) · [MCP tools](docs/mcp-tools.md) · [REST API](docs/rest-api.md) | You are building on it, or checking what an Agent can call. |
| [Changelog](CHANGELOG.md) · [Release notes](docs/releases/) · [Project status](docs/status.md) | You want to know what changed in a version. |
| [Security](SECURITY.md) · [Development setup and tests](CONTRIBUTING.md) · [Release process](docs/release.md) | You are reporting a vulnerability or contributing. |

## License

[MIT](LICENSE)
