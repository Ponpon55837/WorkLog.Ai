<!-- Spare version note: if this README goes live before 1.8.0, take the next line out of the comment.
> This page describes 1.8.0. Until 1.8.0 is released, the download page has an earlier version, and some screens and buttons differ.
-->
# WorkLog.Ai

**English** | [繁體中文](README.zh-TW.md)

**Can a fresh chat tell you why you made a change and what you left untested?**

Yesterday, you asked your coding Agent to switch report dates to UTC. The tests you ran passed, but you left one case for later.

Today, you open a new conversation. You remember the switch to UTC. Which test did you leave out?

With WorkLog.Ai, Codex and Claude Code can save a local record of what changed, why, what you verified, and what’s still open. You can check the record in the Dashboard or ask the next Agent to look it up and cite the source.

An Agent saves each record explicitly, usually because you asked. WorkLog.Ai does not capture whole conversations.

**[Download the desktop App](#download-and-install)** · **[Quick start](#quick-start)**

### A real run

We ran this case in a synthetic demo project, as two separate Claude Code conversations. The first changed the dates, ran the tests and saved the work as asked. The second carried nothing over from the first and received only this:

> Why did we switch to UTC last time? Which case is still unverified? Please cite the source.

**In all three runs, the new conversation found the same unverified case: the daylight-saving changeover day. The question does not mention it.**

The three answers were not identical, and each also listed other things that were unverified or had no automated test. This excerpt is from run 2, which found the earlier work first, then checked the current code and tests (translated from Traditional Chinese):

> **Why we switched to UTC**
>
> `reportDate` used the computer’s time zone, so the same order fell on different days in the Taipei and London reports. With UTC, the result no longer depends on the computer’s time zone. The record marks this as a decision you asked for, and it is confirmed.
> - Source: the “Decisions” field of the work record “Report dates now use UTC”
>
> (part omitted)
>
> **Still unverified: the daylight-saving changeover day**
>
> The report date on the changeover day has not been tested. The record says you decided to “leave it untested for now”, and it is still listed as an open item.
> - Source: the “Decisions”, “Verification gaps” and “Open items” fields of the same record
>
> (rest omitted)

This is the record the answer cites. You can open it and check for yourself:

<img src="docs/images/en-US/handoff-record.png" width="600" alt="The work record “Report dates now use UTC” in the Dashboard. Decisions gives the reason for UTC, marked “Requested by you”. “Not checked (at completion)” lists the daylight-saving changeover day as untested. “Next” has one unticked item: the report date on the changeover day is not tested yet.">

*The content is what run 2 saved, put into a new demo database and shown in the pre-release 1.8.0 Dashboard. The interface is in English; the record stays in its original Traditional Chinese.*

Two names differ between the answer and the screen. “Verification gaps” is “Not checked (at completion)” in the picture, and keeps what was unverified when that work was finished. “Open items” are listed under “Next” in the picture; they are left for later, and are marked completed once dealt with. [Full answers and tool calls of both conversations (Traditional Chinese)](docs/experiments/readme-facts/handoff.md)

Both sides were Claude Code, so this shows a new conversation taking over; we have not run it from Codex to Claude Code.
<!-- To add: the answer and screenshot of a handoff from Codex to Claude Code, once it has run on a computer with Codex; then reword the sentence above. -->

### Already have Git and AGENTS.md. Do you still need this?

If your commit messages already explain the reasons and the test results, Git can give them back to you. Fixed rules can also stay in `AGENTS.md` or `CLAUDE.md`.

WorkLog.Ai is for details like these: Who decided to use UTC? Which tests passed that day? Which case was left for later on purpose? Did anyone verify it afterwards? Who decided, what was tested and what was left out on purpose are all in the same work record, as written at the time.

To see whether anyone verified it, check the **Open items** list. If later work closes the item when it is saved, the list marks it completed and says that later work closed it. From the list you can open the work that first left the item; there is no direct link to the work that verified it, so look for that one under **History**.

## Download and install

WorkLog.Ai is the name of this project; the desktop App you install is called Work Intelligence.

We recommend the desktop App: you set up Agents, check for updates and restore data in it, and it needs no separate Node.js. Download the file for your computer from [GitHub Releases](https://github.com/Ponpon55837/WorkLog.Ai/releases/latest).

| Your computer | File name ends with |
| --- | --- |
| Windows 11 (x64) | `win-x64-setup.exe` |
| Mac with Apple Silicon | `mac-arm64.dmg` |
| Mac with Intel | `mac-x64.dmg` |

There is no Linux desktop installer. On Linux, see [For developers and CLI users](#for-developers-and-cli-users).

Before you install:

- **The installers have no publisher signature.** Windows SmartScreen or macOS Gatekeeper may show a warning. Check the file against `SHA256SUMS.txt` from the same release page first; the user guide has [the steps for checking and opening it (Traditional Chinese)](docs/user-guide.md#桌面-app-檢查更新).
- **Records stay on this computer.** WorkLog.Ai does not upload them. What Codex or Claude Code reads may be sent to a remote model under their own policies.
- **Backups and exports are not encrypted.** Take care where you keep them.

### Set up once

1. **Get started.** Open the App and choose **Start with the defaults**. If it finds an existing database, you can choose **Keep using this data** instead. When it works, the App says “You are ready to go. The Dashboard is open.”
2. **Add a project and start tracking.** In the Dashboard, open **Manage → Projects**, select **Add project**, enter a name and choose the folder. Open the project you just added, select **Recording**, then choose **Start tracking**. The project is now marked **Recording**. An Agent cannot do this step for you.
3. **Connect your Agents.** On the App’s **Agent** tab, select **Preview changes**, review the files, then select **Apply changes**. Open the three dots at the top right and choose **Test the connection**. “Connection works” means the Work Intelligence tool server started and responded. The card stays at **Set up, not confirmed yet** until the Agent uses a Work Intelligence tool. Restart the Agent, open the project you just added, and ask it to check whether Work Intelligence is recording the project. The card should then show **Connected**.

<a id="save-your-first-session-in-three-steps"></a>

## Quick start

1. **Save your first piece of work.** Open a new Agent conversation in the recorded project. After finishing something, say: “Please save this work in Work Intelligence. Include what changed, why, what you tested, and anything left unverified or unfinished.”
   When it works, the record you just saved appears under **History** in the Dashboard.
2. **Open a new conversation and ask, with the other Agent if you like.** In the same project, open a new conversation in Codex or Claude Code. Say: “Look up the last work record in Work Intelligence. Cite the source, summarize the decisions and test results, and list any verification gaps. If the record leaves something out, say so.”
   When it works, the answer cites the title or ID of the source Session.

   ![Diagram: Codex saves a project Session. Claude Code reads its decisions, verification and open items from the same local records.](docs/images/en-US/agent-handoff.svg)
3. **Check the source.** Open the source under **History** and check that the answer matches what was saved. If the record gives no reason, the Agent should say it found none; if it lists unverified items, the answer should name them.
   Each decision is marked **Requested by you** or **Agent’s own choice**. Cases that were not tested are listed under **Not checked (at completion)** in **Verification**.

If the Agent says the project is not registered, or the card does not say **Connected**, see [Agent setup](docs/agent-setup.md#卡片狀態) and [Troubleshooting](docs/troubleshooting.md) (both Traditional Chinese).

## Daily use

| Your situation | Ask your Agent |
| --- | --- |
| You return to a file after two months and cannot remember why it was written that way | “Why did we switch to UTC last time? Show me the Session where we decided.” |
| The same test fails again, and you remember fixing it before | “Have we seen this time-zone test failure before? Which fix did we try, and what was the result?” |
| One Agent stopped halfway and another takes over | “Find the record of the last report date fix. Which case still needs a test?” |
| It is Friday, the weekly report is due, and you cannot recall the week | “What did we finish this week? Write a report and link the source Sessions.” |

You can also look things up in the Dashboard. Press `Ctrl+K` (`⌘K` on macOS) on any page to search, or open **Reports** for a day, week, month, quarter, year or custom period.

### Sessions, Knowledge and Knowledge pages

- A **Session** records one piece of work: its outcome, scope, decisions, verification results and open items. Example: “Report dates now use UTC”.
- **Knowledge** is a practice drawn from Sessions that also applies later. Example: “Report dates are always converted in UTC”. An Agent proposes a candidate and cites its source Session. You choose **Accept**, **Edit and accept** or **Reject** under **Knowledge → To confirm**, or ask an Agent to review it.
- **Knowledge pages** describe each project, such as its architecture and conventions. An Agent rewrites them from saved Sessions and cites the source of each paragraph.

When later work changes a file that a Knowledge entry applies to, the entry is marked **Possibly stale**. You, or an Agent you ask to review it, decide whether it really is. An entry without the mark is not proven valid.

Walkthroughs (animated): [Today](docs/images/en-US/walkthroughs/overview.gif) · [History](docs/images/en-US/walkthroughs/history.gif) · [Open items](docs/images/en-US/walkthroughs/open-items.gif) · [Reports](docs/images/en-US/walkthroughs/reports.gif) · [Knowledge](docs/images/en-US/walkthroughs/knowledge.gif) · [Manage](docs/images/en-US/walkthroughs/projects.gif) · [Usage](docs/images/en-US/walkthroughs/usage.gif) · [System status](docs/images/en-US/walkthroughs/system-status.gif)

## Is it for you?

| Your situation | Our suggestion |
| --- | --- |
| You already have Git plus AGENTS.md or CLAUDE.md | If fixed rules and commit messages are all you need, do not add it. Add WorkLog.Ai when you want to look up earlier work by date, file or verification result. |
| You want whole conversations saved automatically | Not a fit. If the Agent does not save, there is no record; the reminder only reminds and saves nothing itself. |
| You switch between Codex and Claude Code | A fit. Both read and write the same records on this computer. These two are the only Agents supported today. |
| You need live sharing with a team, or sync across devices | Not a fit. The service runs on this computer only. Between two computers, you export and import. |
| You want to manage notes | Use a tool such as Obsidian or Notion, which can hold any content. WorkLog.Ai records project work only. You can copy a Session as Markdown and paste it there; nothing syncs automatically. |

### How it differs from similar projects

- The result, decisions, changed files, commits, verification and open items of one piece of work sit in one Session.
- An Agent saves it explicitly. WorkLog.Ai does not capture conversations and needs no model key.
- Open items have their own list, where you can go back to the source work and mark each one done.
- It produces work reports from a day to a year, and has a desktop App for Windows 11 (x64) and macOS.

Of the 18 projects we checked, these two are the closest:

- **[Memorix](https://github.com/AVIDS2/memorix)** also records a task’s decisions and verification, links to Git commits, and marks doubtful content after the code changes. It supports 21 tools, can capture automatically, and has optional sync between machines. It keeps task records, memories and commit memories apart. We did not find work reports from a day to a year, or a desktop installer.
- **[Loom](https://github.com/ClickHouse/loom)** also has decisions, verification, files and next steps in its session summaries; its memories follow a function when it moves, and a team can share them. Its summary follows one line of work and is rewritten, with older versions kept. We save a separate record for each piece of work.

The other 16: Basic Memory and MemPalace for local memory; claude-mem and ai-memory for automatic capture; the memory built into Claude Code and Codex; beads, Storybloq and Backlog.md for tasks and handoffs; agentsview and Omnilogue for viewing conversations; mem0 and Graphiti as memory libraries; Entire CLI, cogit and Selvedge for decisions and their reasons.

This comes from each project’s official repository, checked on 2026-12-30; we did not install or run them. “Did not find” does not mean the feature does not exist. For the side-by-side comparison, see [the full comparison (Traditional Chinese)](docs/experiments/readme-facts/peers.md).

<a id="your-data-and-backups"></a>

## Your data, privacy and backups

- **Only the projects you choose.** A project is read and recorded only after you set it to **Recording**. An Agent cannot change that. When you open **Manage → Usage**, the App also reads the Claude Code and Codex log files on this computer to count tool calls and tokens. It caches some of these statistics and does not keep the text of conversations.
- **Data stays local.** Records are kept in a SQLite database on this computer, and the service listens on `127.0.0.1` only. The App contacts GitHub only when you select **Check for updates**.
- **Agents have their own policies.** What Codex or Claude Code reads from the records may be sent to a remote model under those policies.
- **Nothing is encrypted.** That covers the database, backups and exports.

| What you want | How |
| --- | --- |
| Back up | While the local service is running, it makes at most one automatic backup per day and keeps the latest three by default. To create one now, select **Back up now**. The button is under **Manage → Backup and restore** in the Dashboard. |
| Restore | On the App’s **Data** tab, choose **Restore from backup**. **It replaces the whole current database.** The App backs up the current data first; if the database cannot be read, or an unfinished change is beside it, the App renames the original files and keeps them. Details: [interrupted restores and unreadable databases (Traditional Chinese)](docs/user-guide.md#4-中斷或原資料庫讀不出來). |
| Move to a new computer that has no records to keep yet | On the old computer, open **Backup and restore** and select **Export the whole database**. In the App on the new one, restore from that file. If the project folders are somewhere else, the App asks where they are now. |
| Both computers have records to keep | On one, select projects under **Backup and restore** and export them; import the file on the same page of the other. You see a preview before anything is written. When both computers changed the same record and the order can't be told, you choose which side to keep, one by one or all at once. Work reports stay on the original computer. |

[Full backup and restore guide (Traditional Chinese)](docs/user-guide.md#備份與還原) · [Security design and reporting a vulnerability (Traditional Chinese)](SECURITY.md)

## Upgrading to 1.8

<!-- To measure again on the last version: the numbers marked * in this section were taken on cc89b54963ca9b7dbfde7ec50200a6e54b77fdeb (2026-12-26). Run compare.mjs again before the release and update:
  1. first start 2.3 / 7.3 s
  2. search index 34 s / about 3 min
  3. database size 91 → 153 MB, 385 → 611 MB
  The speed figures are only in the measurement notes; update them from the same run.
  "What the tools of both versions returned" was taken on 860c9fffeb4f3015a28db101cee5656c7396edb3 (2026-12-30); run answers.mjs again on the last version too.
-->

**Before you upgrade**, make sure the database is on a local disk, not in a cloud-synced folder or on a network or external disk. **During the upgrade**, the App’s **Status** tab says “The database needs an update”; choose **Back up and update database**. **Afterwards**, close and reopen any Agent conversation that was already open.

| What to expect | 5,010 Sessions | 20,020 Sessions |
| --- | --- | --- |
| The first start takes | about 2.3 s* | about 7.3 s* |
| The search index is rebuilt in the background, and search finds nothing until it is done | about 34 s* | about 3 min* |
| The database file grows | 91 → 153 MB* | 385 → 611 MB* |

A backup from before the upgrade is kept as well.

### What the tools of both versions returned

The same synthetic data, and the same questions, put to 1.7.36 and to a development version before the 1.8.0 release:

| What was looked up | 1.7.36 | 1.8.0 |
| --- | --- | --- |
| Search for “日光節約” (daylight saving), which appears only in the unverified scope of one record | 0 records | Finds “修正報表日期” (Fix report dates); the matched field is the unverified scope (`verificationGaps`) |
| Rules that apply to `src/oauth.ts`, when the only rule applies to `**/auth.ts` | Returns that rule | No rule applies |
| List the candidates to confirm, 230 in all | Lists 200 and does not say there are more | Lists 230 and reports the total, 230 |
| Read the version history of a Knowledge page with 60 versions | Goes back to version 11 | Goes back to version 1 |
| Send evidence again after it was voided | Says it is attached, though it is still void | Says this evidence is void |

\* Taken before the release; they will be measured again on the last version. The numbers come from one Linux cloud machine with 4 CPUs and synthetic data. Windows, macOS and the desktop App were not measured.

Some operations are faster and some are slower: see [all 25 operations, the method and its limits (Traditional Chinese)](docs/experiments/readme-facts/README.md).

## For developers and CLI users

For everyday use, choose the desktop App. This section is for developers and for systems without an installer, such as Linux.

To start from source, run `pnpm bootstrap` in the project folder, then `pnpm start`. You need Node.js 24.24.0 or later in 24.x, or 26.15.1 or later; [CONTRIBUTING.md](CONTRIBUTING.md) has the requirements and test commands. If you would rather not build it yourself, use the [standalone package (Traditional Chinese)](docs/standalone.md).

## Documentation

Most documents are in Traditional Chinese.

| What you want | Document |
| --- | --- |
| Learn what each page does | [User guide](docs/user-guide.md) |
| Set up an Agent, or fix an error | [Agent setup](docs/agent-setup.md) · [Troubleshooting](docs/troubleshooting.md) |
| Compare similar projects, or see how we measured | [Similar projects](docs/experiments/readme-facts/peers.md) · [Measurements](docs/experiments/readme-facts/README.md) · [Evidence for this README](docs/experiments/readme-facts/readme-evidence.md) |
| See what a version changed | [Changelog](CHANGELOG.md) · [Release notes](docs/releases/) · [Project status](docs/status.md) |
| Run it from the command line, or build on it | [Standalone package](docs/standalone.md) · [Start at login](docs/service.md) · [Architecture](docs/architecture.md) · [MCP tools](docs/mcp-tools.md) · [REST API](docs/rest-api.md) · [Release process](docs/release.md) |

License: [MIT](LICENSE)
