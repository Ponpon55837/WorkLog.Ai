# WorkLog.Ai

**English** | [繁體中文](README.zh-TW.md)

**Give AI coding agents verified experience, not just memory.**

Developer Work Intelligence for Codex and Claude Code. WorkLog.Ai keeps a local record of what changed in a project, why you chose an approach, and which checks passed or failed. When you return to a file or switch Agents, you can ask for the earlier decision and the evidence behind it.

[Download](#download-and-install) · [First Session](#save-your-first-session-in-three-steps) · [How it works](#how-it-works) · [Daily use](#daily-use) · [Dashboard walkthroughs](#dashboard-walkthroughs) · [Your data and backups](#your-data-and-backups) · [Documentation](#documentation)

## Download and install

We recommend the Work Intelligence desktop App. It runs on Windows 11 (x64) and macOS, and you set up Agents, update, back up and restore inside it. Download the file for your computer from [GitHub Releases](https://github.com/Ponpon55837/WorkLog.Ai/releases/latest).

| Your computer | File name ends with |
| --- | --- |
| Windows 11 (x64) | `win-x64-setup.exe` |
| Mac with Apple Silicon | `mac-arm64.dmg` |
| Mac with Intel | `mac-x64.dmg` |

The installers have no publisher signature. Windows SmartScreen or macOS Gatekeeper may show a warning. The release includes `SHA256SUMS.txt` for checking your download. [Installation and checksum instructions (Traditional Chinese)](docs/user-guide.md#桌面-app-檢查更新)

To update later, open the App’s **Settings** tab and select **Check for updates**. The App contacts GitHub only when you press that button.

## Save your first Session in three steps

1. **Choose a project.** Open the App and choose **Start with the defaults**, or **Keep using this data** if it finds an existing database. The Dashboard opens when setup finishes. Later, you can open it from the system tray with **Open Dashboard**. Under **Manage → Projects**, select **Add project**, choose your folder, then set it to **Recording**. Only you can enable recording for a project.
2. **Connect an Agent.** On the desktop App’s **Agent** tab, choose Codex or Claude Code. Select **Preview changes**, review the files, then select **Apply changes**, open the three dots at the top right and choose **Test the connection**. Open a new Agent conversation in the tracked project.
3. **Save and check the result.** After completing a task, ask “Please save this work in WorkLog.Ai, including what we tested and what’s still open.” In the Dashboard, open **History** and select the new Session.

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

![Save a Session, review a lesson as Knowledge, recall its source, and record what held up in later work.](docs/images/en-US/experience-loop.svg)

### How does work pass from one Agent to another?

Codex can save that a report fix passed the UTC test and that the daylight-saving case is still open. Open Claude Code in the same tracked project and it can retrieve that Session through MCP, check the outstanding case and record the result.

![Codex saves a project Session. Claude Code reads its decisions, verification and open items from the same local records.](docs/images/en-US/agent-handoff.svg)

### How does a lesson become Knowledge, and how is it kept correct?

A Session describes one change. If its lesson applies more broadly, an Agent can propose a Knowledge candidate that cites the source Session. On the **To confirm** tab of **Knowledge**, check the evidence and choose **Accept**, **Edit and accept** or **Reject**. You can also explicitly ask an Agent to review pending items.

When a later Session changes the files an entry applies to, or reports that it no longer holds, the entry is flagged **Possibly stale** or **Needs review**. While the staleness check is still catching up, a notice above the list says so; an entry without a flag is not proven valid. You can mark it **Still valid**, update it or archive it. An Agent you ask to review it can also write a new entry that replaces it; the old entry is archived. Archiving deletes nothing, and each entry keeps its change history. [Knowledge review guide (Traditional Chinese)](docs/user-guide.md#知識)

![A candidate cites a source Session and becomes Knowledge when accepted. When it is flagged as possibly stale or needing review, you can mark it still valid, replace it or archive it.](docs/images/en-US/knowledge-lifecycle.svg)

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
| **Today** | See the **Needs attention** list and the work finished today. |
| **History** | Search Sessions by keyword, project and date, then open one to read or edit it. |
| **Open items** | On the **Open items** tab of **History**, review follow-ups, open their source Sessions and mark finished items as done. |
| **Reports** | Build a report for a day, week, month, quarter, year or custom range from saved Sessions. Download it as Markdown or JSON. |
| **Knowledge** | Work through decisions and candidates in **To confirm**, and read confirmed content in **Entries** and **Knowledge pages**. |
| **Connections** | **Threads** shows Sessions joined by “continues” links as one line, with what is still owed. **Timeline** shows each day's work by verification result. **Often changed files** lists the files changed by the most Sessions. |
| **Manage** | Add a project and choose whether to record it. **Backup and restore** holds backups, exports and imports; **Preferences** holds language and editor. |
| **Usage** | Under **Manage**. Token and tool-call totals read from the Claude Code and Codex logs on this computer. |
| **System status** | Under **Manage**. See what needs fixing, the app version, and the state of the database and backups. |

Press `Ctrl+K` (`⌘K` on macOS) on any page to search Sessions, Knowledge, the text of Knowledge pages and the app pages. A Knowledge page result opens at the matching section.

### Dashboard walkthroughs

Expand a page to see its guided demo. The highlights show where to click.

<details open>
<summary>Today · Follow a reminder</summary>

Select a reminder in **Needs attention**. The right side shows its reason and source, and you can mark it done there.

![A Needs attention reminder that opens its open item](docs/images/en-US/walkthroughs/overview.gif)

</details>

<details>
<summary>History · Search and inspect a Session</summary>

Enter a keyword under **More filters** and open a matching Session to read its outcomes, verification, and evidence. A **Partially verified** Session lists the coverage gaps at the time of verification.

![Searching History and opening a Session to review its verification and open items](docs/images/en-US/walkthroughs/history.gif)

</details>

<details>
<summary>Open items · Review and close a follow-up</summary>

Select an open item and open its source Session from the reader. After completing the follow-up, choose **Mark done**.

![Opening a follow-up's source Session and marking the item done](docs/images/en-US/walkthroughs/open-items.gif)

</details>

<details>
<summary>Reports · Download a weekly report</summary>

Select **Week**, then choose **Download Markdown** from **Export**.

![Switching to a weekly report and downloading Markdown from the Export menu](docs/images/en-US/walkthroughs/reports.gif)

</details>

<details>
<summary>Knowledge · Trace a page to its source</summary>

Open **Knowledge pages**, select a page, and follow a section's citation to its source Session.

![Opening a Knowledge page and following a section's citation back to its Session](docs/images/en-US/walkthroughs/knowledge.gif)

</details>

<details>
<summary>Connections · Follow a thread and see often changed files</summary>

In **Threads**, pick a thread to see the Sessions that continue one another, what is still owed and the decisions made. Switch to **Often changed files** to see which files the most Sessions changed.

![Follow a thread of Sessions, then open the often changed files](docs/images/en-US/walkthroughs/graph.gif)

</details>

<details>
<summary>Manage · Check tracking and find backups</summary>

Select a project to see whether it is recorded, then open **Backup and restore** to find backup, export, and import options.

![Finding a project's tracking status and opening Backup and restore](docs/images/en-US/walkthroughs/projects.gif)

</details>

<details>
<summary>Usage · Run a usage scan</summary>

Choose the projects and date range, then select **Scan again** to see token usage for that scope; the page scans once when it opens.

![Choosing a usage date range, running a scan, and reviewing the token totals](docs/images/en-US/walkthroughs/usage.gif)

</details>

<details>
<summary>System status · Check Agent connections</summary>

Open **Manage → Agent connections** to see Codex and Claude Code.

![Refreshing system status and finding the Agent connections section](docs/images/en-US/walkthroughs/system-status.gif)

</details>

### In the App window

The tabs are on the left side of the window. Each page keeps its main buttons in the toolbar at the top, and the less frequent actions under the three dots at the right of it.

| Tab | What you do there |
| --- | --- |
| **Status** | Check that the service and database are running. |
| **Agent** | Connect Codex or Claude Code. **Undo the last change**, under the three dots, puts the Agent’s files back. |
| **Settings** | Language, port, **Start at login**, **Check for updates** and **Change the backup location…**. |
| **Data** | **Restore from backup**, **Maintain the database…** and **Check integrity**. |
| **Diagnostics** | Preview the report, then **Export diagnostics…**. Personal paths, auth codes and e-mail addresses are masked. The App does not upload the file. |

## Your data and backups

Only projects you explicitly set to **Recording** are read and recorded. The dashboard connects to a service listening on `127.0.0.1`. Codex and Claude Code use a local MCP server to access the same SQLite database.

![The dashboard, MCP server and SQLite records are local. The Agent host may send tool results to a remote model.](docs/images/en-US/local-privacy.svg)

Your Agent host may send tool results to a remote model under its own policy. Backups and exports are **unencrypted**, so choose where you store and share them. [Security and vulnerability reporting](SECURITY.md) · [Backup and restore (Traditional Chinese)](docs/user-guide.md#備份與還原)

| When you want to… | Do this |
| --- | --- |
| Back up now | In the Dashboard, open **Manage → Backup and restore** and select **Back up now**. An automatic backup also runs once a day, and the latest 3 are kept by default. |
| Restore a backup | In the App window, open the **Data** tab and select **Restore from backup**. The App backs up the current data first. An older backup cannot be restored over a database in a synced folder, on a network or removable drive, or with other hard links; the App then offers **Copy to a local folder and update**, which restores it to a new local database. |
| Upgrade with a database that is not on a local disk | Move the database to a local disk first. The desktop App does not update it in place in a synced folder, on a network or external drive, or when the file has other hard links, but an Agent or a command that opens it with the new version first updates it where it is. |
| A start fails after copying to a local disk | The copied file is kept, one more for each try. Delete it yourself once you are sure you do not need it. |
| Move to a new computer | Restore the backup there. If project folders recorded in the backup are not on that computer, the App asks where they are now. |
| Combine records from two computers | Under **Backup and restore**, tick the projects on one and export them, then choose that file under **Import** on the other. The import shows a preview before anything is written. Reports stay on the computer that made them. |
| Keep backups in another folder | On the **Settings** tab, select **Change the backup location…**. Existing backups stay where they are. |

## Common questions

<details>
<summary>Does my work record leave this computer?</summary>

Work Intelligence stores records in a local SQLite database, and its service listens on `127.0.0.1`. Your Agent host is separate: it may send tool results, including records it reads, to a remote model under its own policy.

</details>

<details>
<summary>Can an Agent start recording a project by itself?</summary>

No. A project is recorded only after you set it to **Recording** under **Manage → Projects**. An Agent cannot change that status.

</details>

<details>
<summary>Is every conversation saved automatically?</summary>

No. A Session is saved when the Agent saves it, usually because you asked. Agent setup also adds a save reminder. If the Agent’s hooks are enabled, it prompts the Agent once when the Agent changed files in a tracked project and the turn ended without saving.

</details>

<details>
<summary>Which Agents are supported?</summary>

The **Agent** tab sets up Codex and Claude Code. The Code tab in Claude Desktop reads the Claude Code setup; its regular chats use a separate config file that you edit yourself. See [Agent setup (Traditional Chinese)](docs/agent-setup.md#claude-desktop).

</details>

<details>
<summary>Is there a Linux installer?</summary>

No. Releases include installers for Windows and macOS only. Command-line users can run the [standalone package (Traditional Chinese)](docs/standalone.md), which needs Node.js 24.24.0 or later on the 24 line, or 26.15.1 and later.

</details>

Something not working? See [Troubleshooting (Traditional Chinese)](docs/troubleshooting.md).

## For developers and CLI users

For everyday use, take the [desktop App](#download-and-install). The routes below are for developers, and for systems with no installer (Linux, for example; see the [standalone package (Traditional Chinese)](docs/standalone.md)).

Working from a checkout: run `pnpm bootstrap`, then `pnpm start` to open the local dashboard. Prerequisites and test commands are in [CONTRIBUTING.md](CONTRIBUTING.md).

## Documentation

The guides below are in Traditional Chinese.

| Document | When to read it |
| --- | --- |
| [User guide](docs/user-guide.md) | You want every Dashboard page and App tab explained, including [Usage](docs/user-guide.md#用量), [Reports](docs/user-guide.md#報告) and the [Connections](docs/user-guide.md#關聯). |
| [Agent setup](docs/agent-setup.md) | An Agent card is not **Connected**, or you want to know what the App writes. |
| [Troubleshooting](docs/troubleshooting.md) | The App, the connection or an import shows an error. |
| [Standalone package](docs/standalone.md) · [Start at login](docs/service.md) | You run Work Intelligence from the command line. |
| [Architecture](docs/architecture.md) · [MCP tools](docs/mcp-tools.md) · [REST API](docs/rest-api.md) | You are building on it, or checking what an Agent can call. |
| [Changelog](CHANGELOG.md) · [Release notes](docs/releases/) · [Project status](docs/status.md) | You want to know what changed in a version. |
| [Security](SECURITY.md) · [Development setup and tests](CONTRIBUTING.md) · [Release process](docs/release.md) | You are reporting a vulnerability or contributing. |

## License

[MIT](LICENSE)
