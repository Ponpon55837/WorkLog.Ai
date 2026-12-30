<!-- Draft. Links are relative to this folder and change when the file moves to the repository root. Screenshot slots are marked "Screenshot:". Sources are in claims.md. -->

# WorkLog.Ai

**English** | [繁體中文](draft.zh-TW.md)

WorkLog.Ai keeps the work Codex and Claude Code have done on your own computer: what changed, why, what was verified and what is still open. You can look it up when you return to the same code, or when another Agent takes over.

## What it is for

| What happens | What you can look up |
| --- | --- |
| You return to a file after two months and can't recall why it was written that way | The file's history, and the piece of work where the decision was made |
| The same test fails again and you remember fixing it once | Earlier work that mentions the error, with what was tried and how it went |
| One Agent stopped halfway and another takes over | What the last piece of work left unverified, and its open items |
| It is Friday and you need a weekly report | A report built from saved work, with each item linked to its source |

It does not record conversations by itself. An Agent saves each piece of work, usually because you asked.

## Getting started

We recommend the Work Intelligence desktop App. It runs on Windows 11 (x64) and macOS, and you don’t need to install Node.js separately. Download it from [GitHub Releases](https://github.com/Ponpon55837/WorkLog.Ai/releases/latest).

> Screenshot: the App's first-run setup

1. **Choose a project.** Open the App and select **Start with the defaults**. When the Dashboard opens, go to **Manage → Projects**, select **Add project**, choose a folder and set it to **Recording**.
2. **Connect an Agent.** On the App's **Agent** tab, choose Codex or Claude Code. Select **Preview changes**, review them, select **Apply changes**, then **Test the connection**. Open a new Agent conversation in that project.
3. **Save the first piece of work.** When a task is done, tell the Agent: “Please save this work in WorkLog.Ai, including what we tested and what's still open.”

The Dashboard's **History** page then shows its outcome, decisions, verification and open items.

> Screenshot: the first piece of work in **History**

> **For developers**: you can also start from source. Run `pnpm bootstrap` in the project folder, then `pnpm start`.

## What it keeps and how to look it up

| Record | What it holds |
| --- | --- |
| Session | One piece of work: outcome, scope, decisions, verification and open items |
| Knowledge | A lesson drawn from a Session and accepted. Agents can recall it later |
| Knowledge pages | Pages that describe each project, with the source Session of each paragraph |

You can ask the Agent, for example “Why did we convert timestamps in the report formatter?” You can also press `Ctrl+K` (`⌘K` on macOS) in the Dashboard to search.

When later work changes a file that a Knowledge item applies to, the item is flagged **Possibly stale**. Whether it really is stale is decided by you, or by an Agent you ask to review it.

> Screenshot: the contents of a Session

## What 1.8.0 fixes

For each row, 1.7.36 and a development build of 1.8.0 were given the same synthetic data and the same question. The table shows what each one answered.

| Situation | 1.7.36 | 1.8.0 |
| --- | --- | --- |
| An Agent taking over searches for “daylight saving”, which appears only in what the last piece of work left unverified | Finds nothing | Finds it, and says the match is in the unverified scope |
| Before changing `src/oauth.ts`, an Agent asks which rules apply. The project has one rule, for `auth.ts` | Offers the `auth.ts` rule | Says no rule applies |
| You filter a report's source evidence by a file name. The file is the fifth one that piece of work changed | 0 results | Finds the file |
| A rule was rewritten twice, then you restored the first version. An Agent asks for the retry limit | Gives both as current: 5 from the first version, 3 from the third | Gives only 3, from the third version |
| A Knowledge page has 60 versions and you want the first | The list stops at version 11 | You can read back to version 1 |
| You ask whether two files are related. The link is in the project's oldest piece of work, with 50 newer ones after it | Says no | Says yes |
| 230 candidates are waiting for you | Lists 200 and does not say there are more | Lists all 230 and gives the total |
| An Agent sends evidence that was already voided | Says it was attached, while it is still voided | Says the evidence is voided |

## Performance

Some things are faster in 1.8.0 and some are slower. Most differences are too small to notice on screen. The table shows medians of 7 runs in milliseconds, with 1.7.36 on the left and a development build of 1.8.0 on the right. “Small” is 5,010 Sessions and “medium” is 20,020.

| Operation | Small | Medium | Result |
| --- | --- | --- | --- |
| Normal start | 397 → 535 | 411 → 550 | Slower by about 0.14 s |
| Open the overview, all data loaded | 912 → 937 | 3008 → 3108 | About the same. With more data both take about 3 s |
| Open a Session | 63 → 70 | 77 → 99 | Slower, not noticeable |
| Next page of History | 37 → 71 | 89 → 74 | Slower on small, faster on medium, not noticeable |
| Ctrl+K search | 303 → 315 | 583 → 641 | About the same |
| Search History for a common word | 92 → 97 | 364 → 437 | 20% slower on medium, not noticeable |
| Page 40 of History (server time) | 45 → 6 | 107 → 8 | Faster, not noticeable |
| File hotspots (server time) | 34 → 16 | 162 → 40 | Faster |
| Month timeline (server time) | 4 → 11 | 10 → 22 | Slower, not noticeable |
| Agent gets context for a task | 130 → 82 | 905 → 967 | Faster on small, about the same on medium |
| Agent gets the history of a busy file | 13 → 13 | 43 → 22 | Faster on medium, not noticeable |
| Agent reads a Session | 7 → 9 | 6 → 10 | Slower, not noticeable |
| Agent saves a Session | 65 → 54 | 858 → 862 | Faster on small, about the same on medium |

The first start after upgrading takes longer: about 2.3 seconds on small and 7.3 on medium. The search index is then rebuilt in the background, which takes about 34 seconds on small and 3 minutes on medium. Search has no results during that time. The database file also grows, from 91 MB to 153 MB on small and from 385 MB to 611 MB on medium. A backup from before the upgrade is kept as well.

These numbers come from one Linux cloud machine with 4 CPUs and synthetic data. Windows, macOS and the desktop App were not measured, and your computer will differ.

> **For developers**: the full tables, method and limits are in the [measurement notes (Traditional Chinese)](README.md). Run these commands in the checkout to repeat the small tier. `../old` is an installed and built checkout of 1.7.36.

```sh
measure() { node docs/experiments/readme-facts/compare.mjs --old=../old --work=../run --tier=S "$@"; }
measure --stage=fixture
for stage in start agent http screen; do measure --stage=$stage --runs=7; done
node docs/experiments/readme-facts/report.mjs --work=../run --tier=S
```

## Compared with similar projects

WorkLog.Ai is a work record for people and Agents to share: Agents save the work they did, you read and edit it in the Dashboard, and the next Agent picks up from the same record.

- One piece of work stays together: the outcome, decisions, changed files, commit, verification and open items are in the same Session.
- Reports cover a day, week, month, quarter, year or custom range, built from saved work.
- Open items have their own list. You can go back to the source of each one, then mark it done.
- If two computers each replace the same old rule with a new one, both are kept after an import and you decide which stay. For other data the newer copy wins by default, and you see a preview before anything is written.
- There is a desktop App for Windows 11 (x64) and macOS.

[Memorix](https://github.com/AVIDS2/memorix) is very close to ours: it also records decisions and verification for a task, links to Git commits, and marks content as suspect when the code changes. It supports 21 tools, can capture automatically, and has optional sync between devices. WorkLog.Ai supports only Codex and Claude Code, and does not capture conversations; an Agent has to save explicitly. Memorix keeps task records, memories and commit memories apart, while we keep them in one record. We did not find daily-to-yearly work reports or a desktop installer in Memorix. [Loom](https://github.com/ClickHouse/loom) is also close: its session briefs hold decisions, verification, files and next steps, and its memories follow functions as they move.

Each row of the table shows one to three examples of a kind of project. It is not a ranking. The answers come from each project’s official repository or documentation, checked on 2026-12-30. “Not found” means it was not in the files we read this time, not that the project lacks the feature.

| Kind and examples | What it keeps | How it is written | Stale or conflicting content |
| --- | --- | --- | --- |
| Local memory: [Memorix](https://github.com/AVIDS2/memorix), [Basic Memory](https://github.com/basicmachines-co/basic-memory), [MemPalace](https://github.com/MemPalace/mempalace) | Memories, task records and Git commits (Memorix), Markdown notes (Basic Memory), conversations word for word (MemPalace) | Agents can write to all three, and all three have hooks that save automatically | Memorix marks content as suspect when the code it refers to changes. Basic Memory has a skill for tidying up, and MemPalace can mark facts as ended |
| Automatic capture: [claude-mem](https://github.com/thedotmack/claude-mem), [ai-memory](https://github.com/akitaonrails/ai-memory) | Notes made from what the Agent did; ai-memory also keeps handoffs | Hooks record automatically. claude-mem has a second Agent summarize, while ai-memory uses no model by default | claude-mem: not found. ai-memory: memories fade over time, and likely contradictions are flagged |
| Built into the Agent: [Claude Code](https://code.claude.com/docs/en/memory), [Codex](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/memories/README.md) | Claude Code: rules in CLAUDE.md, and auto memory. Codex: memories made from earlier conversations | Claude Code: people write the rules, Claude writes auto memory. Codex: once turned on, a model works in the background | Claude Code: may pick either one, and a command audits them. Codex: a model resolves it while consolidating |
| Tasks and handoffs: [beads](https://github.com/gastownhall/beads), [Storybloq](https://github.com/Storybloq/storybloq), [Backlog.md](https://github.com/MrLesk/Backlog.md) | Tasks and their dependencies; Storybloq also keeps handoffs and lessons, Backlog.md decisions and documents | Agents or people create them with commands; Agents can also write to Storybloq through MCP | All three can mark what replaced an entry: tasks in beads, lessons in Storybloq, decisions in Backlog.md |
| Conversation viewers: [agentsview](https://github.com/kenn-io/agentsview), [Omnilogue](https://github.com/jhlee0409/omnilogue) | No records of your own to write; they read the conversations Agents already keep on the computer | Conversation files are read automatically | agentsview: extracted knowledge can be approved or archived (experimental). Omnilogue: not found |
| Memory libraries: [mem0](https://github.com/mem0ai/mem0), [Graphiti](https://github.com/getzep/graphiti) | mem0: memories extracted from messages. Graphiti: facts and relations over time | Your program calls them, and a model extracts | mem0: only adds and never overwrites; expiry dates are supported. Graphiti: old facts are marked invalid, not deleted |
| Decisions and reasons: [Entire CLI](https://github.com/entireio/cli), [cogit](https://github.com/erensrtky/cogit), [Selvedge](https://github.com/masondelan/selvedge) | The conversation behind each commit (Entire CLI), or decisions, reasons and rejected options (cogit, Selvedge) | Entire CLI and cogit record automatically. With Selvedge, you or an Agent save explicitly | cogit can mark decision documents superseded, and Selvedge lists decisions due for another look. Entire CLI: not found |
| Linked to code: [Loom](https://github.com/ClickHouse/loom) | Memories linked to functions and files, and session briefs | Agents save memories. Plugins save briefs automatically before compaction and at session end | Marked when the function or file changes, naming the commit |
| WorkLog.Ai | One piece of work: outcome, decisions, changed files, commit, verification and open items; plus reusable Knowledge | Agents, when you ask; you can edit in the Dashboard | Knowledge is flagged as possibly stale when the files it applies to change later, for you or an Agent to review |

Installation differs, and several projects need Node.js or Python first; for WorkLog.Ai we recommend the desktop App, which needs no separate runtime, but there is no Linux desktop installer and the installers have no publisher signature.

How to install each project, licences, where data is kept, keys, supported Agents, export and interfaces for each project are in the [full comparison](peers.md); every project we found and the selection rule are in the [inventory](peers-inventory.md) (both in Traditional Chinese).

### When another project fits better

- You mainly use Agents other than Codex and Claude Code: choose another tool, such as Memorix, claude-mem or ai-memory. WorkLog.Ai currently supports only Codex and Claude Code.
- You switch between many Agents, or want automatic capture with memory kept locally: Memorix. You want notes as files you can edit, or need them on several devices: Basic Memory. You want conversations back word for word: MemPalace.
- You don’t want to ask the Agent to save: claude-mem or ai-memory. Both record automatically and support more Agents; a team can also share ai-memory.
- You use only Claude Code or only Codex and need rules and a few preferences: their built-in memory. There is nothing to install; in Codex, turn it on first.
- You want to plan tasks before Agents start: beads suits several Agents sharing long tasks that depend on each other, Storybloq has a workflow from planning and review to handoff, and Backlog.md has a board and acceptance criteria.
- You only want to find earlier conversations without changing how you work: agentsview or Omnilogue. Both read the conversation files you already have; agentsview also reports usage and cost.
- You are building your own Agent or app: mem0 or Graphiti. Both can be embedded in your program; choose Graphiti when you need facts as of a point in time.
- You want to get from a commit or a line of code back to the reason: Entire CLI keeps the whole conversation, and cogit records decisions and rejected options automatically. You only want to save decisions explicitly and say when to look at them again: Selvedge.
- Your code is often refactored and you want memory to follow functions as they move, or a team needs to share it: Loom.
- You use Codex or Claude Code and want to look up, on your own computer, what was done, why, whether it was verified and what is left: WorkLog.Ai.

### If you already use notes, issues or Git

These are not similar projects, but some people use them to record what Agents do, or let Agents read and write them directly. “What it adds” and “What it lacks” are our judgement compared with WorkLog.Ai; templates or plugins can fill part of the gap.

| Tool | What it adds | What it lacks | When it is enough | Using it with WorkLog.Ai |
| --- | --- | --- | --- | --- |
| Notes: [Obsidian](https://github.com/obsidianmd/obsidian-skills), [Notion](https://github.com/makenotion/notion-mcp-server) | Holds any kind of content; Notion has a hosted service | No fixed fields for verification, changed files or open items; notes don’t flag themselves when files change | You already keep and tidy your own notes | Copy a Session as Markdown, or download a Knowledge page or report as Markdown, and paste it yourself; nothing syncs automatically |
| Issue trackers: [GitHub Issues](https://docs.github.com/en/issues/tracking-your-work-with-issues/learning-about-issues/about-issues), [Linear](https://docs.github.com/en/copilot/how-tos/copilot-integrations/integrate-cloud-agent-with-linear), [Jira](https://github.com/atlassian/atlassian-mcp-server) | Shared and assigned across a team; merging a PR on GitHub can close the issue | Centred on work to be done; you write in the decisions and verification afterwards | Every piece of work has an issue, and the result is written there | Paste a Session’s Markdown into an issue; nothing is created or synced automatically |
| Git history with [ADRs](https://github.com/adr/madr) (architecture decision records) | Travels with the project; `git blame` shows which commit a line came from | Anything left out of the commit message can’t be found; you update the status of an ADR yourself | Commit messages are thorough and important decisions have ADRs | A Session records the commit hash, so you can match them up; it does not write ADRs for you |
| Markdown in the project: [CLAUDE.md](https://code.claude.com/docs/en/memory), [AGENTS.md](https://github.com/agentsmd/agents.md), [planning files](https://github.com/OthmanAdi/planning-with-files) | Nothing to install; Claude Code reads CLAUDE.md when it starts | You tidy the files as they grow; no filtering by date or verification result | You need only a few rules, or track only the work in hand | Keep rules in these files; copy a Session as Markdown and save it in the project yourself |

## When it is not a good fit

- You want everything recorded automatically. If the Agent does not save, there is no record. The reminder only reminds; it does not save for you.
- You need team sharing or sync between devices. The service is available only on this computer, and moving records to another one takes an export and an import.
- You mainly use Agents other than Codex and Claude Code.
- You are on Linux and need a desktop installer.
- You need installers signed by a publisher, or encrypted backups. Neither is available today.
- You only need a few fixed rules. CLAUDE.md or AGENTS.md is enough.

## Installation and privacy

| Your computer | File name ends with |
| --- | --- |
| Windows 11 (x64) | `win-x64-setup.exe` |
| Mac with Apple Silicon | `mac-arm64.dmg` |
| Mac with Intel | `mac-x64.dmg` |

The installers have no publisher signature, so Windows SmartScreen or macOS Gatekeeper may show a warning. You can check your download against `SHA256SUMS.txt` on the same release page.

- Only projects you set to **Tracked** are recorded. An Agent cannot change that.
- Records are stored in a SQLite database on this computer, and the service listens only on `127.0.0.1`.
- WorkLog.Ai does not upload your records. What Codex or Claude Code reads may be sent to a remote model under its own policy.
- The App contacts GitHub only when you select **Check for updates**.
- A backup runs once a day, and the latest 3 are kept by default. Backups and exports are not encrypted, so take care where you store them.
- To restore one, open the App's **Data** tab and select **Restore from a backup**.

See the [user guide](../../user-guide.md) and [Agent setup](../../agent-setup.md) (both in Traditional Chinese), and the [security notes](../../../SECURITY.md). Licensed under [MIT](../../../LICENSE).
