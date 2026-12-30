# 同類專案盤點

查證日期：2026-12-30。這裡列出盤點時找到、用途有重疊的 203 個專案，其中 18 個入選，逐項比較寫在 [peers.md](peers.md)。各類依星數排列；星數只用來套用選法，不代表品質。

## 選法

先定規則，再套用到每一個專案：

- **R1 公開可查**：原始碼或官方文件能打開，也找得到授權或使用條款。
- **R2 仍在維護**：2026-10-01 以後有推送，也就是查證日前 90 天內。
- **R3 問題有重疊**：替編碼 Agent 保存跨工作階段的工作、決策、任務或對話。只做程式碼索引、只管動工前的規格、只負責執行 Agent 的不算。
- **R4 每類最多三個**：使用者較多的、做法和本產品最接近的，再加一個做法不同或原有草稿已經列出的專案。使用者數以 GitHub 星數代替。

R4 的「做法最接近」與「做法不同」需要人判斷，每個入選專案都寫了理由。Claude Code 的儲存庫沒有 GitHub 能辨識的授權，它依官方條款使用，所以仍算符合 R1。

## 資料怎麼來

- 名稱、星數、最近推送與授權來自 GitHub 官方搜尋 API。「最近推送」是任何分支最後一次推送的時間，不是發行日期。
- 「GitHub 未辨識」代表儲存庫有授權檔，但 GitHub 沒有認出是哪一種；「未標示」代表 API 沒有回傳授權。
- † 是盤點開始前就列出的名稱。其中 memo-mcp 對到 `jagoff/memo`，因為它的 MCP 執行檔叫這個名字；這項對應來自搜尋結果。
- 每類用兩種以上的搜尋詞，再和 [awesome-mcp-servers](https://github.com/punkpeye/awesome-mcp-servers)、[awesome-claude-code](https://github.com/hesreallyhim/awesome-claude-code)、[awesome-agent-kanban](https://github.com/mschr703/awesome-agent-kanban) 對照。最後用 12 組新的搜尋詞再找一次，沒看過而且滿 1,000 星的有 7 個，都是 Obsidian 筆記庫或個人技能包，沒有新的做法。
- 入選的專案才打開原始碼或文件逐項核對。沒有入選的多數只看名稱、說明與上述欄位，分類可能有誤。
- 星數 100 以下的小專案很多，尤其是記憶伺服器與交接範本，這裡沒有全部列出。

不在 GitHub 上、或主要文件讀不到的：

| 名稱 | 類別 | 結果 |
| --- | --- | --- |
| Cursor Rules | 內建記憶與規則檔 | 不入選：`cursor.com` 在這個環境讀不到 |
| [GitHub Copilot 的記憶](https://docs.github.com/en/copilot/concepts/agents/copilot-memory) | 內建記憶與規則檔 | 不入選：本類已由本產品支援的兩個 Agent 代表 |

## 全部名單

### 本機記憶伺服器與檔案記憶

主要靠 Agent 或人明確寫入，資料放在自己的電腦或專案裡。共 63 個。

| 專案 | 星數 | 最近推送 | 授權 | 結果 |
| --- | ---: | --- | --- | --- |
| [MemPalace/mempalace](https://github.com/MemPalace/mempalace) | 61,191 | 2026-12-25 | MIT | **入選**：星數是本類最多 |
| [EverMind-AI/EverOS](https://github.com/EverMind-AI/EverOS) | 14,231 | 2026-12-29 | Apache-2.0 | 不入選：本類已有三個代表 |
| [Gentleman-Programming/engram](https://github.com/Gentleman-Programming/engram)† | 8,747 | 2026-12-29 | MIT | 不入選：本類已有三個代表 |
| [eugeniughelbur/obsidian-second-brain](https://github.com/eugeniughelbur/obsidian-second-brain) | 5,826 | 2026-12-29 | MIT | 不入選：本類已有三個代表 |
| [breferrari/obsidian-mind](https://github.com/breferrari/obsidian-mind) | 5,639 | 2026-12-22 | MIT | 不入選：本類已有三個代表 |
| [basicmachines-co/basic-memory](https://github.com/basicmachines-co/basic-memory) | 5,149 | 2026-12-29 | AGPL-3.0 | **入選**：原有草稿的六個之一；代表人可以直接編輯的檔案 |
| [Ar9av/obsidian-wiki](https://github.com/Ar9av/obsidian-wiki) | 4,170 | 2026-12-29 | MIT | 不入選：本類已有三個代表 |
| [zilliztech/memsearch](https://github.com/zilliztech/memsearch) | 3,134 | 2026-12-29 | MIT | 不入選：本類已有三個代表 |
| [tigerless-labs/agent-memory](https://github.com/tigerless-labs/agent-memory) | 3,052 | 2026-12-16 | MIT | 不入選：本類已有三個代表 |
| [cytostack/openwolf](https://github.com/cytostack/openwolf) | 2,505 | 2026-10-19 | AGPL-3.0 | 不入選：本類已有三個代表 |
| [doobidoo/mcp-memory-service](https://github.com/doobidoo/mcp-memory-service)† | 2,246 | 2026-12-29 | Apache-2.0 | 不入選：本類已有三個代表 |
| [huggingface/funes](https://github.com/huggingface/funes) | 1,848 | 2026-12-29 | Apache-2.0 | 不入選：本類已有三個代表 |
| [Dataojitori/nocturne_memory](https://github.com/Dataojitori/nocturne_memory) | 1,459 | 2026-12-14 | MIT | 不入選：本類已有三個代表 |
| [AVIDS2/memorix](https://github.com/AVIDS2/memorix) | 1,019 | 2026-12-29 | Apache-2.0 | **入選**：本類做法和我們最接近 |
| [0xK3vin/MegaMemory](https://github.com/0xK3vin/MegaMemory) | 962 | 2026-12-27 | MIT | 不入選：本類已有三個代表 |
| [alioshr/memory-bank-mcp](https://github.com/alioshr/memory-bank-mcp) | 924 | 2025-08-20 | MIT | 不入選：超過 90 天沒有更新（R2） |
| [riponcm/projectmem](https://github.com/riponcm/projectmem) | 913 | 2026-12-25 | MIT | 不入選：本類已有三個代表 |
| [okf-memory/okf-agent-memory](https://github.com/okf-memory/okf-agent-memory) | 912 | 2026-12-10 | MIT | 不入選：本類已有三個代表 |
| [blader/napkin](https://github.com/blader/napkin) | 897 | 2026-02-21 | MIT | 不入選：超過 90 天沒有更新（R2） |
| [shaneholloman/mcp-knowledge-graph](https://github.com/shaneholloman/mcp-knowledge-graph) | 888 | 2026-05-29 | MIT | 不入選：超過 90 天沒有更新（R2） |
| [mnemon-dev/mnemon](https://github.com/mnemon-dev/mnemon) | 814 | 2026-12-28 | Apache-2.0 | 不入選：本類已有三個代表 |
| [alash3al/stash](https://github.com/alash3al/stash) | 772 | 2026-11-28 | Apache-2.0 | 不入選：本類已有三個代表 |
| [GreatScottyMac/context-portal](https://github.com/GreatScottyMac/context-portal) | 764 | 2026-01-27 | Apache-2.0 | 不入選：超過 90 天沒有更新（R2） |
| [mindmuxai/brain.md](https://github.com/mindmuxai/brain.md) | 752 | 2026-11-13 | Apache-2.0 | 不入選：本類已有三個代表 |
| [itechmeat/open-second-brain](https://github.com/itechmeat/open-second-brain) | 676 | 2026-12-28 | MIT | 不入選：本類已有三個代表 |
| [samvallad33/vestige](https://github.com/samvallad33/vestige) | 667 | 2026-12-29 | AGPL-3.0 | 不入選：本類已有三個代表 |
| [KirtiRamchandani/memory.cpp](https://github.com/KirtiRamchandani/memory.cpp) | 623 | 2026-11-02 | MIT | 不入選：本類已有三個代表 |
| [RooAGI/Membrick](https://github.com/RooAGI/Membrick) | 603 | 2026-12-29 | Apache-2.0 | 不入選：本類已有三個代表 |
| [scope-recall/scope-recall-hermes](https://github.com/scope-recall/scope-recall-hermes) | 551 | 2026-12-24 | MIT | 不入選：本類已有三個代表 |
| [mcncarl/Mote](https://github.com/mcncarl/Mote) | 509 | 2026-12-24 | MIT | 不入選：本類已有三個代表 |
| [obra/private-journal-mcp](https://github.com/obra/private-journal-mcp) | 506 | 2026-11-13 | MIT | 不入選：本類已有三個代表 |
| [Autoloops/greplica](https://github.com/Autoloops/greplica) | 442 | 2026-07-30 | MIT | 不入選：超過 90 天沒有更新（R2） |
| [Lyellr88/marm-memory](https://github.com/Lyellr88/marm-memory) | 442 | 2026-12-24 | Apache-2.0 | 不入選：本類已有三個代表 |
| [tudoumashu/ai-memory-skillpack](https://github.com/tudoumashu/ai-memory-skillpack) | 428 | 2026-09-08 | MIT | 不入選：超過 90 天沒有更新（R2） |
| [Goldentrii/AgentRecall-X](https://github.com/Goldentrii/AgentRecall-X) | 380 | 2026-12-19 | MIT | 不入選：本類已有三個代表 |
| [plur-ai/plur](https://github.com/plur-ai/plur) | 331 | 2026-12-29 | Apache-2.0 | 不入選：本類已有三個代表 |
| [oleksiijko/pmb](https://github.com/oleksiijko/pmb) | 301 | 2026-11-11 | Apache-2.0 | 不入選：本類已有三個代表 |
| [qualixar/superlocalmemory](https://github.com/qualixar/superlocalmemory) | 300 | 2026-12-22 | AGPL-3.0 | 不入選：本類已有三個代表 |
| [memory-graph/memory-graph](https://github.com/memory-graph/memory-graph) | 263 | 2026-09-16 | MIT | 不入選：超過 90 天沒有更新（R2） |
| [omega-memory/omega-memory](https://github.com/omega-memory/omega-memory) | 237 | 2026-10-09 | Apache-2.0 | 不入選：本類已有三個代表 |
| [petabridge/memorizer](https://github.com/petabridge/memorizer) | 224 | 2026-12-24 | MIT | 不入選：本類已有三個代表 |
| [GabrielMartinMoran/mind](https://github.com/GabrielMartinMoran/mind) | 210 | 2026-10-30 | MIT | 不入選：本類已有三個代表 |
| [Coding-Dev-Tools/engraphis](https://github.com/Coding-Dev-Tools/engraphis) | 186 | 2026-12-29 | Apache-2.0 | 不入選：本類已有三個代表 |
| [joseairosa/recall](https://github.com/joseairosa/recall) | 180 | 2026-10-26 | MIT | 不入選：本類已有三個代表 |
| [28naem-del/mnemosyne](https://github.com/28naem-del/mnemosyne) | 172 | 2026-12-29 | MIT | 不入選：本類已有三個代表 |
| [Avinash-jetwani/jevmem](https://github.com/Avinash-jetwani/jevmem) | 172 | 2026-12-27 | MIT | 不入選：本類已有三個代表 |
| [mraza007/echovault](https://github.com/mraza007/echovault) | 152 | 2026-07-24 | MIT | 不入選：超過 90 天沒有更新（R2） |
| [mkreyman/mcp-memory-keeper](https://github.com/mkreyman/mcp-memory-keeper) | 137 | 2026-12-21 | MIT | 不入選：本類已有三個代表 |
| [uudam42/agent-memory-engine](https://github.com/uudam42/agent-memory-engine) | 128 | 2026-10-02 | MIT | 不入選：本類已有三個代表 |
| [Dicklesworthstone/eidetic_engine_cli](https://github.com/Dicklesworthstone/eidetic_engine_cli) | 127 | 2026-12-22 | GitHub 未辨識 | 不入選：本類已有三個代表 |
| [AEndrix03/Graft](https://github.com/AEndrix03/Graft) | 114 | 2026-12-25 | Apache-2.0 | 不入選：本類已有三個代表 |
| [sulabhdubey/rta-smriti-brain](https://github.com/sulabhdubey/rta-smriti-brain) | 110 | 2026-12-23 | MIT | 不入選：本類已有三個代表 |
| [upstash/memo](https://github.com/upstash/memo) | 109 | 2026-01-28 | MIT | 不入選：超過 90 天沒有更新（R2） |
| [ccf/agentcairn](https://github.com/ccf/agentcairn) | 84 | 2026-12-24 | Apache-2.0 | 不入選：本類已有三個代表 |
| [roampal-ai/roampal-core](https://github.com/roampal-ai/roampal-core) | 54 | 2026-09-26 | Apache-2.0 | 不入選：超過 90 天沒有更新（R2） |
| [ipiton/agent-memory-mcp](https://github.com/ipiton/agent-memory-mcp)† | 48 | 2026-12-29 | MIT | 不入選：本類已有三個代表 |
| [kage-core/Kage](https://github.com/kage-core/Kage) | 41 | 2026-08-29 | GPL-3.0 | 不入選：超過 90 天沒有更新（R2） |
| [jagoff/memo](https://github.com/jagoff/memo)† | 29 | 2026-12-30 | MIT | 不入選：本類已有三個代表 |
| [RMANOV/sqlite-memory-mcp](https://github.com/RMANOV/sqlite-memory-mcp)† | 20 | 2026-12-26 | MIT | 不入選：本類已有三個代表 |
| [firatmio/aletheia](https://github.com/firatmio/aletheia) | 20 | 2026-10-25 | Apache-2.0 | 不入選：本類已有三個代表 |
| [mnardit/agent-recall](https://github.com/mnardit/agent-recall)† | 15 | 2026-04-03 | MIT | 不入選：超過 90 天沒有更新（R2） |
| [jungjaehoon-lifegamez/MAMA](https://github.com/jungjaehoon-lifegamez/MAMA) | 15 | 2026-12-28 | MIT | 不入選：本類已有三個代表 |
| [nikitacometa/mnemon-memory-mcp](https://github.com/nikitacometa/mnemon-memory-mcp)† | 4 | 2026-07-17 | MIT | 不入選：超過 90 天沒有更新（R2） |

### 自動擷取對話的記憶

用掛鉤或對話檔自動記錄，再整理成記憶。共 21 個。

| 專案 | 星數 | 最近推送 | 授權 | 結果 |
| --- | ---: | --- | --- | --- |
| [thedotmack/claude-mem](https://github.com/thedotmack/claude-mem) | 124,560 | 2026-12-30 | Apache-2.0 | **入選**：星數是本類最多；原有草稿的六個之一 |
| [rohitg00/agentmemory](https://github.com/rohitg00/agentmemory) | 31,185 | 2026-12-30 | Apache-2.0 | 不入選：本類已有兩個代表 |
| [akitaonrails/ai-memory](https://github.com/akitaonrails/ai-memory) | 17,437 | 2026-12-27 | MIT | **入選**：本類做法和我們最接近：交接內容含未完成事項 |
| [campfirein/byterover-cli](https://github.com/campfirein/byterover-cli) | 4,946 | 2026-06-25 | GitHub 未辨識 | 不入選：超過 90 天沒有更新（R2） |
| [parcadei/Continuous-Claude-v3](https://github.com/parcadei/Continuous-Claude-v3) | 3,965 | 2026-11-16 | MIT | 不入選：本類已有兩個代表 |
| [cortexkit/magic-context](https://github.com/cortexkit/magic-context) | 2,750 | 2026-12-29 | MIT | 不入選：本類已有兩個代表 |
| [MemTensor/memmy-agent](https://github.com/MemTensor/memmy-agent) | 2,427 | 2026-12-29 | MIT | 不入選：本類已有兩個代表 |
| [memorax-ai/memorax-code](https://github.com/memorax-ai/memorax-code) | 2,182 | 2026-12-29 | MIT | 不入選：本類已有兩個代表 |
| [BayramAnnakov/claude-reflect](https://github.com/BayramAnnakov/claude-reflect) | 2,055 | 2026-10-03 | MIT | 不入選：本類已有兩個代表 |
| [vshulcz/deja-vu](https://github.com/vshulcz/deja-vu) | 2,052 | 2026-12-29 | MIT | 不入選：本類已有兩個代表 |
| [tickernelz/opencode-mem](https://github.com/tickernelz/opencode-mem) | 1,991 | 2026-12-28 | MIT | 不入選：本類已有兩個代表 |
| [coleam00/claude-memory-compiler](https://github.com/coleam00/claude-memory-compiler) | 1,341 | 2026-04-06 | 未標示 | 不入選：超過 90 天沒有更新（R2） |
| [JuliusBrussee/cavemem](https://github.com/JuliusBrussee/cavemem) | 682 | 2026-11-17 | MIT | 不入選：本類已有兩個代表 |
| [Dicklesworthstone/cass_memory_system](https://github.com/Dicklesworthstone/cass_memory_system) | 501 | 2026-12-22 | GitHub 未辨識 | 不入選：本類已有兩個代表 |
| [buildingjoshbetter/TrueMemory](https://github.com/buildingjoshbetter/TrueMemory) | 385 | 2026-12-23 | AGPL-3.0 | 不入選：本類已有兩個代表 |
| [prime-radiant-inc/engineering-notebook](https://github.com/prime-radiant-inc/engineering-notebook) | 369 | 2026-06-09 | Apache-2.0 | 不入選：超過 90 天沒有更新（R2） |
| [yoloshii/ClawMem](https://github.com/yoloshii/ClawMem) | 216 | 2026-12-29 | MIT | 不入選：本類已有兩個代表 |
| [nanafy/memhole](https://github.com/nanafy/memhole) | 198 | 2026-12-25 | Apache-2.0 | 不入選：本類已有兩個代表 |
| [djolex999/vir](https://github.com/djolex999/vir) | 27 | 2026-12-26 | MIT | 不入選：本類已有兩個代表 |
| [lukaszraczylo/claude-mnemonic](https://github.com/lukaszraczylo/claude-mnemonic) | 22 | 2026-12-26 | MIT | 不入選：本類已有兩個代表 |
| [forjd/brain](https://github.com/forjd/brain) | 2 | 2026-05-21 | MIT | 不入選：超過 90 天沒有更新（R2） |

### Agent 或編輯器內建記憶與規則檔

Agent 本身的記憶功能，或給它讀的規則檔與範本。共 7 個。

| 專案 | 星數 | 最近推送 | 授權 | 結果 |
| --- | ---: | --- | --- | --- |
| [anthropics/claude-code](https://github.com/anthropics/claude-code) | 160,919 | 2026-12-29 | 未標示 | **入選**：原有草稿的六個之一；本產品支援的 Agent |
| [openai/codex](https://github.com/openai/codex) | 140,598 | 2026-12-28 | Apache-2.0 | **入選**：原有草稿的六個之一；本產品支援的 Agent |
| [buildermethods/agent-os](https://github.com/buildermethods/agent-os) | 5,711 | 2026-10-07 | MIT | 不入選：規則檔範本或同步工具，做法由內建記憶代表 |
| [vanzan01/cursor-memory-bank](https://github.com/vanzan01/cursor-memory-bank) | 3,056 | 2026-05-26 | 未標示 | 不入選：超過 90 天沒有更新（R2） |
| [centminmod/my-claude-code-setup](https://github.com/centminmod/my-claude-code-setup) | 2,796 | 2026-12-24 | MIT | 不入選：規則檔範本或同步工具，做法由內建記憶代表 |
| [GreatScottyMac/roo-code-memory-bank](https://github.com/GreatScottyMac/roo-code-memory-bank) | 1,665 | 2025-05-15 | Apache-2.0 | 不入選：超過 90 天沒有更新（R2） |
| [PanisHandsome/ai-rules-sync](https://github.com/PanisHandsome/ai-rules-sync) | 99 | 2026-06-03 | MIT | 不入選：超過 90 天沒有更新（R2） |

### 任務與交接追蹤

保存要做的事、相依關係、交接內容。共 25 個。

| 專案 | 星數 | 最近推送 | 授權 | 結果 |
| --- | ---: | --- | --- | --- |
| [gastownhall/beads](https://github.com/gastownhall/beads) | 29,954 | 2026-12-29 | MIT | **入選**：星數是本類最多；原有草稿的六個之一 |
| [BloopAI/vibe-kanban](https://github.com/BloopAI/vibe-kanban)† | 29,109 | 2026-12-05 | Apache-2.0 | 不入選：重點是開工作區執行 Agent；本類已有三個代表 |
| [OthmanAdi/planning-with-files](https://github.com/OthmanAdi/planning-with-files) | 28,867 | 2026-12-29 | MIT | 不入選：本類已有三個代表 |
| [eyaltoledano/claude-task-master](https://github.com/eyaltoledano/claude-task-master)† | 28,684 | 2026-12-15 | GitHub 未辨識 | 不入選：本類已有三個代表；授權另有限制，GitHub 未辨識 |
| [automazeio/ccpm](https://github.com/automazeio/ccpm) | 8,523 | 2026-11-04 | MIT | 不入選：本類已有三個代表 |
| [MrLesk/Backlog.md](https://github.com/MrLesk/Backlog.md)† | 7,968 | 2026-12-29 | MIT | **入選**：代表把任務放成專案裡的 Markdown |
| [kungfu-systems/kungfu](https://github.com/kungfu-systems/kungfu) | 4,549 | 2026-11-24 | Apache-2.0 | 不入選：本類已有三個代表 |
| [Dicklesworthstone/beads_rust](https://github.com/Dicklesworthstone/beads_rust) | 1,196 | 2026-12-29 | GitHub 未辨識 | 不入選：本類已有三個代表 |
| [sno-ai/sno-station](https://github.com/sno-ai/sno-station) | 1,042 | 2026-12-29 | Apache-2.0 | 不入選：本類已有三個代表 |
| [Storybloq/storybloq](https://github.com/Storybloq/storybloq) | 796 | 2026-12-27 | GitHub 未辨識 | **入選**：本類做法和我們最接近 |
| [joelhooks/swarm-tools](https://github.com/joelhooks/swarm-tools) | 765 | 2026-12-10 | 未標示 | 不入選：GitHub 沒有標示授權（R1） |
| [leodavinci1/kanbots](https://github.com/leodavinci1/kanbots) | 633 | 2026-05-25 | MIT | 不入選：超過 90 天沒有更新（R2） |
| [ljtn/epiq](https://github.com/ljtn/epiq) | 599 | 2026-12-21 | MIT | 不入選：本類已有三個代表 |
| [kenn-io/kata](https://github.com/kenn-io/kata) | 588 | 2026-12-29 | MIT | 不入選：本類已有三個代表 |
| [saltbo/agent-kanban](https://github.com/saltbo/agent-kanban) | 514 | 2026-11-13 | GitHub 未辨識 | 不入選：本類已有三個代表 |
| [dollspace-gay/chainlink](https://github.com/dollspace-gay/chainlink) | 366 | 2026-08-09 | MIT | 不入選：超過 90 天沒有更新（R2） |
| [jayminwest/seeds](https://github.com/jayminwest/seeds) | 133 | 2026-11-06 | MIT | 不入選：本類已有三個代表 |
| [Agent-Field/plandb](https://github.com/Agent-Field/plandb) | 118 | 2026-09-24 | Apache-2.0 | 不入選：超過 90 天沒有更新（R2） |
| [wilbeibi/catchup](https://github.com/wilbeibi/catchup) | 95 | 2026-12-29 | MIT | 不入選：本類已有三個代表 |
| [blader/baton](https://github.com/blader/baton) | 62 | 2026-06-14 | MIT | 不入選：超過 90 天沒有更新（R2） |
| [fxstein/ai-todo](https://github.com/fxstein/ai-todo) | 19 | 2026-12-22 | Apache-2.0 | 不入選：本類已有三個代表 |
| [colinsurprenant/director](https://github.com/colinsurprenant/director) | 17 | 2026-12-27 | Apache-2.0 | 不入選：本類已有三個代表 |
| [Adamchanadam/agent-handoff-kit](https://github.com/Adamchanadam/agent-handoff-kit) | 16 | 2026-11-21 | MIT | 不入選：本類已有三個代表 |
| [pengelbrecht/ticks](https://github.com/pengelbrecht/ticks)† | 10 | 2026-12-23 | MIT | 不入選：本類已有三個代表 |
| [daniil4545/tix](https://github.com/daniil4545/tix) | 0 | 2026-11-13 | MIT | 不入選：本類已有三個代表 |

### 對話紀錄檢視與搜尋

讀 Agent 已經寫在本機的對話檔。共 22 個。

| 專案 | 星數 | 最近推送 | 授權 | 結果 |
| --- | ---: | --- | --- | --- |
| [kenn-io/agentsview](https://github.com/kenn-io/agentsview) | 6,826 | 2026-12-30 | MIT | **入選**：星數是本類最多 |
| [jhlee0409/omnilogue](https://github.com/jhlee0409/omnilogue) | 2,392 | 2026-12-30 | MIT | **入選**：本類使用者較多的桌面程式 |
| [simonw/claude-code-transcripts](https://github.com/simonw/claude-code-transcripts) | 1,760 | 2026-02-12 | Apache-2.0 | 不入選：超過 90 天沒有更新（R2） |
| [specstoryai/getspecstory](https://github.com/specstoryai/getspecstory) | 1,403 | 2026-12-28 | Apache-2.0 | 不入選：本類已有兩個代表 |
| [Dicklesworthstone/coding_agent_session_search](https://github.com/Dicklesworthstone/coding_agent_session_search) | 1,380 | 2026-12-29 | GitHub 未辨識 | 不入選：本類已有兩個代表 |
| [daaain/claude-code-log](https://github.com/daaain/claude-code-log) | 1,294 | 2026-12-27 | MIT | 不入選：本類已有兩個代表 |
| [jazzyalex/agent-sessions](https://github.com/jazzyalex/agent-sessions) | 982 | 2026-12-19 | MIT | 不入選：本類已有兩個代表 |
| [jerrywu001/cc-sessions-viewer](https://github.com/jerrywu001/cc-sessions-viewer) | 426 | 2026-12-13 | MIT | 不入選：本類已有兩個代表 |
| [nicosuave/memex](https://github.com/nicosuave/memex) | 369 | 2026-12-29 | MIT | 不入選：本類已有兩個代表 |
| [lovstudio/Ataru](https://github.com/lovstudio/Ataru) | 365 | 2026-08-24 | Apache-2.0 | 不入選：超過 90 天沒有更新（R2） |
| [cordwainersmith/Claudoscope](https://github.com/cordwainersmith/Claudoscope)† | 285 | 2026-12-28 | MIT | 不入選：本類已有兩個代表 |
| [nickelsec/bough](https://github.com/nickelsec/bough) | 135 | 2026-12-26 | MIT | 不入選：本類已有兩個代表 |
| [PixelPaw-Labs/codex-trace](https://github.com/PixelPaw-Labs/codex-trace) | 130 | 2026-12-26 | MIT | 不入選：本類已有兩個代表 |
| [vtemian/claude-notes](https://github.com/vtemian/claude-notes) | 105 | 2026-02-10 | MIT | 不入選：超過 90 天沒有更新（R2） |
| [HizTam/codex-history-viewer](https://github.com/HizTam/codex-history-viewer) | 54 | 2026-12-27 | MIT | 不入選：本類已有兩個代表 |
| [BetaBots-LLC/callimachus](https://github.com/BetaBots-LLC/callimachus) | 52 | 2026-12-28 | AGPL-3.0 | 不入選：本類已有兩個代表 |
| [lucasbabur/cutokyo](https://github.com/lucasbabur/cutokyo) | 50 | 2026-12-25 | Apache-2.0 | 不入選：本類已有兩個代表 |
| [yashagldit/Claude-Code-History-VSCode](https://github.com/yashagldit/Claude-Code-History-VSCode) | 49 | 2026-12-19 | GitHub 未辨識 | 不入選：本類已有兩個代表 |
| [ClickHouse/alexeyprompts](https://github.com/ClickHouse/alexeyprompts) | 30 | 2026-12-25 | GitHub 未辨識 | 不入選：本類已有兩個代表 |
| [JCodesMore/agent-recall](https://github.com/JCodesMore/agent-recall) | 18 | 2026-12-26 | Apache-2.0 | 不入選：本類已有兩個代表 |
| [xingkaixin/codesesh](https://github.com/xingkaixin/codesesh)† | 12 | 2026-12-29 | MIT | 不入選：本類已有兩個代表 |
| [The-Zombie0/Codex-Claude-History-Viewer](https://github.com/The-Zombie0/Codex-Claude-History-Viewer)† | 0 | 2026-04-01 | MIT | 不入選：超過 90 天沒有更新（R2） |

### 記憶函式庫與服務

給開發者接進自己程式的記憶層。共 21 個。

| 專案 | 星數 | 最近推送 | 授權 | 結果 |
| --- | ---: | --- | --- | --- |
| [mem0ai/mem0](https://github.com/mem0ai/mem0) | 71,143 | 2026-12-16 | Apache-2.0 | **入選**：星數是本類最多；原有草稿的六個之一 |
| [volcengine/OpenViking](https://github.com/volcengine/OpenViking) | 44,261 | 2026-12-29 | AGPL-3.0 | 不入選：本類已有兩個代表 |
| [topoteretes/cognee](https://github.com/topoteretes/cognee) | 34,299 | 2026-12-28 | Apache-2.0 | 不入選：本類已有兩個代表 |
| [getzep/graphiti](https://github.com/getzep/graphiti) | 34,037 | 2026-12-30 | Apache-2.0 | **入選**：代表會記錄事實何時失效的做法 |
| [supermemoryai/supermemory](https://github.com/supermemoryai/supermemory)† | 32,375 | 2026-12-29 | MIT | 不入選：本類已有兩個代表 |
| [TencentCloud/TencentDB-Agent-Memory](https://github.com/TencentCloud/TencentDB-Agent-Memory) | 31,745 | 2026-12-29 | GitHub 未辨識 | 不入選：本類已有兩個代表 |
| [letta-ai/letta](https://github.com/letta-ai/letta)† | 25,870 | 2026-10-18 | Apache-2.0 | 不入選：本類已有兩個代表 |
| [MemoriLabs/Memori](https://github.com/MemoriLabs/Memori) | 19,298 | 2026-10-03 | GitHub 未辨識 | 不入選：本類已有兩個代表 |
| [memvid/memvid](https://github.com/memvid/memvid) | 17,575 | 2026-07-14 | Apache-2.0 | 不入選：超過 90 天沒有更新（R2） |
| [NevaMind-AI/memU](https://github.com/NevaMind-AI/memU) | 14,699 | 2026-12-29 | GitHub 未辨識 | 不入選：本類已有兩個代表 |
| [MemTensor/MemOS](https://github.com/MemTensor/MemOS) | 12,727 | 2026-12-29 | Apache-2.0 | 不入選：本類已有兩個代表 |
| [plastic-labs/honcho](https://github.com/plastic-labs/honcho) | 8,641 | 2026-12-29 | AGPL-3.0 | 不入選：本類已有兩個代表 |
| [getzep/zep](https://github.com/getzep/zep)† | 5,063 | 2026-12-04 | Apache-2.0 | 不入選：儲存庫放的是範例與整合；開源的部分由 Graphiti 代表 |
| [letta-ai/letta-code](https://github.com/letta-ai/letta-code) | 4,102 | 2026-12-29 | Apache-2.0 | 不入選：本類已有兩個代表 |
| [agentscope-ai/ReMe](https://github.com/agentscope-ai/ReMe) | 3,977 | 2026-12-29 | Apache-2.0 | 不入選：本類已有兩個代表 |
| [oceanbase/powercontext](https://github.com/oceanbase/powercontext) | 3,136 | 2026-12-29 | Apache-2.0 | 不入選：本類已有兩個代表 |
| [MemMachine/MemMachine](https://github.com/MemMachine/MemMachine) | 3,103 | 2026-12-29 | Apache-2.0 | 不入選：本類已有兩個代表 |
| [moorcheh-ai/memanto](https://github.com/moorcheh-ai/memanto) | 2,544 | 2026-12-18 | Apache-2.0 | 不入選：本類已有兩個代表 |
| [langchain-ai/langmem](https://github.com/langchain-ai/langmem) | 1,835 | 2026-12-14 | MIT | 不入選：本類已有兩個代表 |
| [neo4j-labs/agent-memory](https://github.com/neo4j-labs/agent-memory) | 632 | 2026-12-28 | Apache-2.0 | 不入選：本類已有兩個代表 |
| [caura-ai/caura](https://github.com/caura-ai/caura) | 587 | 2026-12-28 | Apache-2.0 | 不入選：本類已有兩個代表 |

### 決策與程式來由紀錄

把原因、決策或對話連到提交、檔案或 ADR。共 25 個。

| 專案 | 星數 | 最近推送 | 授權 | 結果 |
| --- | ---: | --- | --- | --- |
| [npryce/adr-tools](https://github.com/npryce/adr-tools) | 5,821 | 2024-04-25 | GitHub 未辨識 | 不入選：超過 90 天沒有更新（R2） |
| [entireio/cli](https://github.com/entireio/cli) | 5,442 | 2026-12-29 | MIT | **入選**：仍在維護的專案裡，星數是本類最多 |
| [git-ai-project/git-ai](https://github.com/git-ai-project/git-ai) | 3,098 | 2026-12-28 | Apache-2.0 | 不入選：本類已有三個代表 |
| [adr/madr](https://github.com/adr/madr) | 2,771 | 2026-12-11 | GitHub 未辨識 | 不入選：本類已有三個代表 |
| [thomvaill/log4brains](https://github.com/thomvaill/log4brains) | 1,624 | 2024-12-17 | Apache-2.0 | 不入選：超過 90 天沒有更新（R2） |
| [Siddhant-K-code/agent-trace](https://github.com/Siddhant-K-code/agent-trace) | 318 | 2026-12-29 | MIT | 不入選：本類已有三個代表 |
| [Brain0-ai/brain0](https://github.com/Brain0-ai/brain0) | 277 | 2026-12-26 | Apache-2.0 | 不入選：本類已有三個代表 |
| [erensrtky/cogit](https://github.com/erensrtky/cogit) | 229 | 2026-12-22 | MIT | **入選**：本類做法和我們最接近 |
| [archgate/cli](https://github.com/archgate/cli) | 79 | 2026-12-29 | Apache-2.0 | 不入選：本類已有三個代表 |
| [codeprakhar25/agentdiff](https://github.com/codeprakhar25/agentdiff) | 50 | 2026-06-08 | Apache-2.0 | 不入選：超過 90 天沒有更新（R2） |
| [Ian-stetsenko/lore-protocol](https://github.com/Ian-stetsenko/lore-protocol) | 40 | 2026-12-27 | MIT | 不入選：本類已有三個代表 |
| [tosin2013/mcp-adr-analysis-server](https://github.com/tosin2013/mcp-adr-analysis-server) | 36 | 2026-12-29 | MIT | 不入選：本類已有三個代表 |
| [masondelan/selvedge](https://github.com/masondelan/selvedge) | 32 | 2026-12-29 | MIT | **入選**：代表明確保存單筆決策 |
| [mbeacom/adrkit](https://github.com/mbeacom/adrkit) | 30 | 2026-12-26 | Apache-2.0 | 不入選：本類已有三個代表 |
| [rvdbreemen/adr-kit](https://github.com/rvdbreemen/adr-kit) | 21 | 2026-12-29 | MIT | 不入選：本類已有三個代表 |
| [wasabeef/AgentNote](https://github.com/wasabeef/AgentNote) | 19 | 2026-07-13 | MIT | 不入選：超過 90 天沒有更新（R2） |
| [EvolveHQ/docflow](https://github.com/EvolveHQ/docflow) | 19 | 2026-12-09 | MIT | 不入選：本類已有三個代表 |
| [memvid/adrflow](https://github.com/memvid/adrflow) | 11 | 2025-12-10 | GitHub 未辨識 | 不入選：超過 90 天沒有更新（R2） |
| [mehrtam/gitwhy](https://github.com/mehrtam/gitwhy) | 6 | 2026-07-27 | 未標示 | 不入選：超過 90 天沒有更新（R2） |
| [sqlew-io/sqlew](https://github.com/sqlew-io/sqlew) | 5 | 2026-11-12 | Apache-2.0 | 不入選：本類已有三個代表 |
| [glaydsonboa/traceweave](https://github.com/glaydsonboa/traceweave) | 4 | 2026-12-29 | Apache-2.0 | 不入選：本類已有三個代表 |
| [kurdin/decision-cli](https://github.com/kurdin/decision-cli) | 2 | 2026-02-11 | MIT | 不入選：超過 90 天沒有更新（R2） |
| [Bilanc/posthook](https://github.com/Bilanc/posthook) | 1 | 2026-12-19 | MIT | 不入選：本類已有三個代表 |
| [Muntaha15/CommitEcho](https://github.com/Muntaha15/CommitEcho) | 1 | 2026-10-06 | MIT | 不入選：本類已有三個代表 |
| [Satari4545/ai-git](https://github.com/Satari4545/ai-git) | 0 | 2026-12-20 | AGPL-3.0 | 不入選：本類已有三個代表 |

### 連到程式碼的知識與索引

以程式碼索引為中心，有些把記憶連到函式或檔案。共 7 個。

| 專案 | 星數 | 最近推送 | 授權 | 結果 |
| --- | ---: | --- | --- | --- |
| [Graphify-Labs/graphify](https://github.com/Graphify-Labs/graphify) | 166,503 | 2026-12-29 | Apache-2.0 | 不入選：重點是程式碼索引，不保存做過的工作（R3） |
| [colbymchenry/codegraph](https://github.com/colbymchenry/codegraph) | 81,439 | 2026-12-30 | MIT | 不入選：重點是程式碼索引，不保存做過的工作（R3） |
| [DeusData/codebase-memory-mcp](https://github.com/DeusData/codebase-memory-mcp) | 50,476 | 2026-12-27 | MIT | 不入選：重點是程式碼索引，不保存做過的工作（R3） |
| [oraios/serena](https://github.com/oraios/serena)† | 32,619 | 2026-12-28 | GitHub 未辨識 | 不入選：重點是程式碼索引，不保存做過的工作（R3） |
| [repowise-dev/repowise](https://github.com/repowise-dev/repowise) | 8,718 | 2026-12-29 | AGPL-3.0 | 不入選：也記錄決策並連到檔案，和 Loom 同類；本類已有一個代表 |
| [aoci-spec/aoci-code](https://github.com/aoci-spec/aoci-code) | 3,431 | 2026-12-29 | GitHub 未辨識 | 不入選：重點是程式碼索引，不保存做過的工作（R3） |
| [ClickHouse/loom](https://github.com/ClickHouse/loom)† | 410 | 2026-12-30 | Apache-2.0 | **入選**：本類做法和我們最接近：記憶連到程式碼，改動後標示 |

### 規格驅動開發

先寫規格與計畫，再交給 Agent 實作。共 5 個。

| 專案 | 星數 | 最近推送 | 授權 | 結果 |
| --- | ---: | --- | --- | --- |
| [github/spec-kit](https://github.com/github/spec-kit) | 157,560 | 2026-12-24 | MIT | 不入選：重點是動工前的規格與計畫，不是做完後的紀錄（R3） |
| [Fission-AI/OpenSpec](https://github.com/Fission-AI/OpenSpec) | 78,072 | 2026-12-29 | MIT | 不入選：重點是動工前的規格與計畫，不是做完後的紀錄（R3） |
| [gsd-build/gsd-2](https://github.com/gsd-build/gsd-2) | 7,700 | 2026-05-22 | MIT | 不入選：超過 90 天沒有更新（R2） |
| [gemini-cli-extensions/conductor](https://github.com/gemini-cli-extensions/conductor) | 3,932 | 2026-09-01 | Apache-2.0 | 不入選：超過 90 天沒有更新（R2） |
| [open-kitty/spec-kitty](https://github.com/open-kitty/spec-kitty) | 1,807 | 2026-12-30 | EUPL-1.2 | 不入選：重點是動工前的規格與計畫，不是做完後的紀錄（R3） |

### Agent 工作台與監看

開啟、排程或監看多個 Agent。共 7 個。

| 專案 | 星數 | 最近推送 | 授權 | 結果 |
| --- | ---: | --- | --- | --- |
| [winfunc/opcode](https://github.com/winfunc/opcode) | 22,496 | 2026-11-06 | AGPL-3.0 | 不入選：重點是執行或監看 Agent，不是保存紀錄（R3） |
| [stravu/crystal](https://github.com/stravu/crystal) | 3,136 | 2026-02-26 | MIT | 不入選：超過 90 天沒有更新（R2） |
| [asheshgoplani/agent-deck](https://github.com/asheshgoplani/agent-deck) | 1,474 | 2026-12-29 | MIT | 不入選：重點是執行或監看 Agent，不是保存紀錄（R3） |
| [kbwo/ccmanager](https://github.com/kbwo/ccmanager) | 1,295 | 2026-12-26 | MIT | 不入選：重點是執行或監看 Agent，不是保存紀錄（R3） |
| [hoangsonww/Claude-Code-Agent-Monitor](https://github.com/hoangsonww/Claude-Code-Agent-Monitor) | 1,288 | 2026-12-28 | MIT | 不入選：重點是執行或監看 Agent，不是保存紀錄（R3） |
| [SethGammon/Citadel](https://github.com/SethGammon/Citadel) | 947 | 2026-12-27 | MIT | 不入選：重點是執行或監看 Agent，不是保存紀錄（R3） |
| [dspv/caprock](https://github.com/dspv/caprock)† | 73 | 2026-12-30 | Apache-2.0 | 不入選：重點是執行或監看 Agent，不是保存紀錄（R3） |

## 不是同類，但常拿來做這件事的工具

這些工具用途更廣，不是專門替 Agent 保存工作，所以不算進上面的 203 個，也不套用 R1 到 R4。列入的條件只有一個：有官方外掛、範本或 MCP 連接，或有公開專案真的這樣用。多了什麼、少了什麼與怎麼搭配寫在 [peers.md](peers.md#不是同類但常拿來做這件事的工具)，每項的來源與行號也在那裡。

| 工具 | 類別 | 有人這樣用的證據 | 結果 |
| --- | --- | --- | --- |
| Obsidian | 筆記 | 官方給 Agent 的技能 [obsidian-skills](https://github.com/obsidianmd/obsidian-skills) | **列入** |
| Notion | 筆記 | 官方 [MCP 伺服器](https://github.com/makenotion/notion-mcp-server) | **列入** |
| Logseq | 筆記 | [官方程式](https://github.com/logseq/logseq)內有 MCP 伺服器的程式碼；使用說明讀不到 | 不列入 README：用法查不到 |
| GitHub Issues | 議題追蹤 | 官方 [MCP 伺服器](https://github.com/github/github-mcp-server)；[ccpm](https://github.com/automazeio/ccpm) 用 issue 當 Agent 工作的依據 | **列入** |
| Jira | 議題追蹤 | 官方 [MCP 伺服器](https://github.com/atlassian/atlassian-mcp-server) | **列入** |
| Linear | 議題追蹤 | GitHub 官方的[整合說明](https://docs.github.com/en/copilot/how-tos/copilot-integrations/integrate-cloud-agent-with-linear)；Linear 自己的網站讀不到 | **列入**，只寫這份說明有的事 |
| Git 歷史加 ADR | 專案內的紀錄 | 官方範本 [MADR](https://github.com/adr/madr) | **列入** |
| CLAUDE.md、AGENTS.md 與計畫檔 | 專案內的紀錄 | [Claude Code 官方文件](https://code.claude.com/docs/en/memory)、[AGENTS.md](https://github.com/agentsmd/agents.md)、[planning-with-files](https://github.com/OthmanAdi/planning-with-files) | **列入** |
