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

The Work Intelligence desktop App runs on Windows 11 (x64) and macOS. Download it from [GitHub Releases](https://github.com/Ponpon55837/WorkLog.Ai/releases/latest).

> Screenshot: the App's first-run setup

1. **Choose a project.** Open the App and select **Start with the defaults**. When the Dashboard opens, go to **Projects → Add project**, choose a folder and set it to **Tracked**.
2. **Connect an Agent.** On the App's **Agent** tab, choose Codex or Claude Code. Select **Preview changes**, review them, select **Apply changes**, then **Test the connection**. Open a new Agent conversation in that project.
3. **Save the first piece of work.** When a task is done, tell the Agent: “Please save this work in WorkLog.Ai, including what we tested and what's still open.”

The Dashboard's **Work history** then shows its outcome, decisions, verification and open items.

> Screenshot: the first piece of work in **Work history**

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
| Next page of Work history | 37 → 71 | 89 → 74 | Slower on small, faster on medium, not noticeable |
| Ctrl+K search | 303 → 315 | 583 → 641 | About the same |
| Search Work history for a common word | 92 → 97 | 364 → 437 | 20% slower on medium, not noticeable |
| Page 40 of Work history (server time) | 45 → 6 | 107 → 8 | Faster, not noticeable |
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

This table asks the same questions of several projects that keep memory or work for coding Agents. It is in alphabetical order, not ranked. The answers come from each project's official pages or packages, checked on 2026-12-26. “Not found” means we could not read a primary source this time, not that the project lacks the feature.

| Project | Where data is kept | Who writes it | Needs a cloud service or model key? | Stale or conflicting content | Agents |
| --- | --- | --- | --- | --- | --- |
| [Basic Memory](https://pypi.org/project/basic-memory/1.1.0/) 1.1.0 | Local Markdown files and an index; cloud optional | AI and people | Not for the local version | A skill consolidates conflicting and stale notes, planning first | Claude, Codex, Cursor, ChatGPT and others |
| [beads](https://pkg.go.dev/github.com/gastownhall/beads@v1.4.2) 1.4.2 | A Dolt database in the project, or a Dolt server | Agents or people, with commands | No; optional AI features need a key | Marks what supersedes an item, and lists items not updated for a while | Claude Code, Codex, Cursor and others |
| [Claude Code built-in memory](https://code.claude.com/docs/en/memory) | CLAUDE.md in the project; auto memory in your home folder | People write CLAUDE.md, Claude writes auto memory | Needs an account or provider for Claude | May pick one of two conflicting instructions; a command audits them | Claude Code |
| [claude-mem](https://www.npmjs.com/package/claude-mem/v/17.20.8) 17.20.8 | A local folder with SQLite; cloud sync optional | Captured automatically, summarized by a second agent | No cloud account; summarizing uses the model you choose | Not found | Claude Code, Codex, Cursor, OpenCode and others |
| [Codex built-in memory](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/memories/README.md) 0.180.0 | `~/.codex/memories` in your home folder, plus a local state database | Once turned on, a model processes earlier conversations in the background when a new one starts | Needs an account or provider for Codex | A model resolves it while consolidating; the Agent is told to say when a memory may be stale | Codex |
| [mem0](https://pypi.org/project/mem0ai/2.2.1/) 2.2.1 | A local vector store by default; self-hosted or cloud also available | Your program calls it; a model extracts by default | An OpenAI key by default; other providers work | Extraction only adds and never overwrites; expiry dates are supported | Used as a library or service, not only for coding Agents |
| WorkLog.Ai | Local SQLite | Agents, when you ask; you can edit in the Dashboard | No | Flags items as possibly stale for you or an Agent to review | Codex, Claude Code |

Licences, export, deletion and interfaces are in the [full comparison (Traditional Chinese)](peers.md).

### When another project fits better

- You want notes as files you can edit, or need them on several devices: Basic Memory. Its data is Markdown, and it has a cloud version.
- Several Agents share long tasks that depend on each other: beads. It records dependencies between tasks and syncs through a Git remote.
- You use only Claude Code and need rules and a few preferences: its built-in memory. There is nothing to install, and it loads at the start of a session.
- You use only Codex and want it to remember earlier conversations by itself: its built-in memory. It is off by default, so turn it on first.
- You don't want to ask the Agent to save: claude-mem. It captures work automatically and supports more Agents.
- You are building your own Agent or app: mem0. It is a library you can embed, and both the model and the vector store can be changed.
- You use Codex or Claude Code and want to look up, on your own computer, what was done, why, whether it was verified and what is left: WorkLog.Ai.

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
