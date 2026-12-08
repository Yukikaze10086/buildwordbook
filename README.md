# Worldbook assistant · dsh-worldbook 2.1.0

[![CI](https://github.com/Yukikaze10086/dsh-worldbook/actions/workflows/ci.yml/badge.svg)](https://github.com/Yukikaze10086/dsh-worldbook/actions/workflows/ci.yml)
[![License: AGPL v3](https://img.shields.io/badge/license-AGPL--3.0--or--later-blue.svg)](LICENSE)
![Node](https://img.shields.io/badge/node-%E2%89%A524.9-3c873a)
![DSH](https://img.shields.io/badge/dsh-%E2%89%A50.2.0-6f9bff)

> **中文用户**：完整中文说明见 **[README.zh.md](README.zh.md)**（仓库 About 也附了中文简介）。下面是英文版。

A DeepSeek Harness (DSH) plugin that turns conversations and source material into a **browsable, traceable**
worldbuilding compendium.

English | [中文](README.zh.md)

> **Breaking release (2.1.0)**: neither the tool surface nor the database layout is compatible with 2.0.
> The old single `worldbook` tool (49 actions) and the schema v3 database are no longer recognised.
> Uninstall the old bundle first and run the migration script once — see [`安装说明.md`](安装说明.md).

**Documentation map:**

| Reader | Start here |
|---|---|
| Humans (install / use / workflows) | [`插件说明.md`](插件说明.md) (Chinese) |
| Troubleshooting by symptom | [`常见问题.md`](常见问题.md) (Chinese) |
| Agents / automation | [`AGENTS.md`](AGENTS.md) (Chinese) — tool contracts, panel & scripts, delegation limits |
| Short agent skill | [`skills/worldbook/SKILL.md`](skills/worldbook/SKILL.md) |

## The problem

Settings get buried in chat logs, a change in one place is forgotten in another, and nobody can tell the user's
own words from what the model invented. This plugin makes the setting itself plain text and derives everything
else from it:

```
大肥鱼仓库/<group>/投递/            ← user material (read-only; default group = 未分组)
大肥鱼仓库/<group>/分享链接/        ← txt split from DS share links + 链接清单.txt
大肥鱼工作室/<group>/设定/          ← one .txt per setting entity (the only source of truth)
大肥鱼工作室/<group>/设定.db        ← index (which file, which lines) + revision ledger
大肥鱼工作室/<group>/成品/          ← 世界书.html / .json / mind map / graph / timeline
大肥鱼工作室/<group>/工作区/        ← drafts / trash / 任务书.md / 来源清单.json / 清单.json
大肥鱼工作室/.wb/                   ← features / panel settings / layout (global, not part of a book)
```

> The default group has no special branch: it also has a folder, fixed to `未分组`.
> New groups create `大肥鱼工作室/<group>/`. Legacy single-DB + `创作台/成品库` workspaces are migrated by
> `scripts/migrate-2.1.0.mjs` + `scripts/relayout-v2.mjs`.

- **Body text is always read from the .txt**, never assembled from the database. Delete the database and no
  *body text* is lost (it is rebuilt from the .txt), but **structure** — aliases, relations, timeline and the
  ledger — is gone: `wb_status.structure` remembers it and warns `STRUCTURE_LOST`. A `成品/_store` snapshot
  can restore it.
- **The .txt is written before the ledger**: a crash in between only leaves the index stale (`INDEX_STALE`),
  and the next read repairs it.
- **The ledger lives in the database** (`revisions`): before/after plus a mandatory `reason` on every write.

## Install

```bash
# npm (once published; until then use the GitHub line below)
dsh plugin add dsh-build-worldbook

# local directory (development)
dsh plugin add /absolute/path/to/dsh-worldbook

# or: Settings → Plugins → Add plugin → pick the directory

# straight from GitHub (no clone; the same path the plugin market uses)
dsh plugin add github:Yukikaze10086/dsh-worldbook

# or clone, then add the directory (when you want to edit the code)
git clone https://github.com/Yukikaze10086/dsh-worldbook.git
dsh plugin add /absolute/path/to/dsh-worldbook
```

> On DSH Desktop the profile is managed by the app: a CLI install may land in `profiles/web` and never
> show up in Desktop. Add `github:Yukikaze10086/dsh-worldbook` from **Plugins → Add plugin** instead.

**Restart DSH afterwards** (server-side modules are not hot-reloaded), then open a new session.
The panel lives in the DSH right sidebar as “世界书助手”. No daily CLI, no install scripts, **zero runtime
dependencies**.

## Tools (19 `wb_*`, four families)

| Family | Tools |
|---|---|
| **Read / explore** | `wb_list` `wb_search` `wb_read` `wb_lineage` `wb_brief` `wb_sources` |
| **Write (txt only)** | `wb_draft_write` `wb_draft_read` `wb_write` |
| **Maintain (library)** | `wb_move` `wb_delete` `wb_restore` `wb_groups` `wb_graph_link` |
| **Generate / inspect** | `wb_export_book` `wb_export_mindmap` `wb_export_graph` `wb_status` `wb_validate` |

| Tool | What it does |
|---|---|
| `wb_status` | Workspace status: entries / groups / products / manifest / feature switches / next step — run it first |
| `wb_list` | List entries by category (rev / chars / child count) |
| `wb_search` | `mode:content` searches body text; `mode:index` browses the entry list |
| `wb_read` | Read one entry by line range; clean body, watermark/rev in receipt fields; `nextRange` beyond 6000 chars |
| `wb_brief` | On-demand minimal injection: UID + one-line summary + relations, trimmed to a token budget |
| `wb_sources` | Source ledger: confirmed sources / is-this-path-known / read source text (its line numbers are canonical) |
| `wb_lineage` | Revision history / a full revision / evolution timeline |
| `wb_draft_write` / `wb_draft_read` | Write and read decomposition drafts; aggregate by entity |
| `wb_write` | `create/update/section/append/variant`; content only — rename/merge belongs to `wb_move` |
| `wb_move` | Rename / recategorise / batch move / merge duplicates |
| `wb_delete` / `wb_restore` | Soft delete into the recycle bin / restore |
| `wb_groups` | Volumes: list / create / rename / archive (cannot change a session binding) |
| `wb_graph_link` | Link / unlink / rebuild mentions (neighbours and export live in `wb_export_graph`) |
| `wb_export_book` | Export html/json/markdown, path only; a failed validation never touches an existing product |
| `wb_export_mindmap` | Mind map in five formats |
| `wb_export_graph` | Graph export / neighbour query / stats |
| `wb_validate` | Deterministic checks + `workOrder`; with `text` it only pre-checks, writes nothing |

> The old aliases (`wb_append` / `wb_export` / `wb_mindmap` / `wb_graph` / `wb_evolution`) are **removed**.

## Panel and workflows

```
Check workspace → Smart import → Scan sources → Confirm → Generate instruction
   → paste it into the conversation; the agent writes entries with wb_* → validate
   → “Regenerate” under Outputs → products
```

- **The panel cannot wake the agent**: it prepares material, writes the task brief and derives products;
  the actual writing always happens in the conversation.
- **Zero tokens** for scanning, confirming, task briefs, validation, derivation and the ledger; only the agent's
  writing costs tokens.
- Two workflows: **A direct** (cheapest) and **B decompose-then-aggregate** (more hallucination-resistant).
  The tool layer enforces two-phase by default: an entry that cites `用户原文：path#lines` must have a draft
  covering the same span, otherwise `NEEDS_DRAFT`.

## Entry document

```markdown
# 天使
简介：One sentence saying what this setting is.
详情：Several paragraphs: the rule, its limits, its consequences.
用户原文：
大肥鱼仓库/未分组/投递/稿子.txt#12-20
> The user's own words (quoted)
AI 补充：
整理：Restated as a rule, no new mechanics introduced.
## 生理结构
简介：A child facet of the same entity.
详情：……
用户原文：
大肥鱼仓库/未分组/投递/稿子.txt
```

- The first line `# name` must match the last filename segment.
- One entity per file; facets are `##` child blocks, without limit.
- Exactly five field names: 简介 / 详情 / 用户原文 / AI 补充 (`来源：` is the legacy spelling).
- The filename carries the category, separated by the **full-width** bar: `种族与生命｜天使.txt`
  (add a middle segment when you need one: `种族与生命｜种族｜天使.txt`).

## Three guarantees

1. **No silent overwrite**: updating an existing entry requires `baseRev`; a content-hash mismatch returns
   `REV_CONFLICT` plus a three-way diff under `工作区/冲突/`.
2. **No broken files**: every name segment is sanitised (rejects `/ \ : * ? " < > |`, the full-width bar,
   control characters, `..`, trailing dots, Windows reserved names) and every write is prefix-checked.
   Unparsable files are never overwritten.
3. **No group leak**: group bindings live in the plugin data directory (not the workspace). Crossing groups
   returns `GROUP_FORBIDDEN`, never an empty result.

## Groups (volumes)

A group is one task batch. `00` is the default group (directories are the root); other groups live under
`设定/<dir>/` and are created lazily on first write. A session is bound to exactly one group; with a single
group the first call auto-binds and warns, with several groups a human picks in the panel.
**Only the panel writes bindings**; `wb_groups` can create/rename/archive but cannot change the current group.

## Feature switches

`<workspace>/.wb/features.json` (defaults):

```json
{ "read": true, "search": true, "write": true, "delete": true, "append": true,
  "export": true, "mindmap": false, "graph": false, "evolution": false,
  "validate": false, "unrestricted": false }
```

A disabled tool returns `FEATURE_DISABLED` and names the switch. Changes apply immediately.
Mind map / graph / evolution / validate also have panel-side toggles — **both** must be on.

## Migrating a 2.0 database

```bash
node scripts/migrate-2.1.0.mjs --workspace <workspace> --dry-run   # report only; old db and .txt untouched
node scripts/migrate-2.1.0.mjs --workspace <workspace>             # switches only after the shadow check passes
```

The old database is read-only throughout (renamed `.bak-{ts}` after a successful switch); the ledger is imported
with its original `rev`. Exit codes: `0` ok / `1` validation failed (nothing switched) / `2` precondition unmet /
`4` empty workspace.

## Compatibility

| Item | Requirement |
|---|---|
| DSH | `>=0.2.0` |
| Node | `>=24.9.0` (`node:sqlite` `DatabaseSync`) |
| Runtime dependencies | **none** |

> **Pre-release hosts work too**: DSH evaluates `engines.dsh` with `includePrerelease`, so a build like
> `0.2.2-rc.3` satisfies `>=0.2.0`. Ordinary `peerDependencies` ranges would need an explicit prerelease
> branch; this plugin has no dependencies, so it does not apply.

## Tests

```bash
node test/run.mjs                  # every suite (exits 3 when nothing is selected)
node test/run.mjs --batch R2       # one batch
WB_SAMPLE_WORKSPACE=<2.0 workspace> node test/run.mjs --suite 迁移
npm run verify                     # check + build + test
```

`test-results.json` records `layer / kind / status / pass` per suite.

## Layout

```
index.js            registration and forwarding only (19 wb_* tools + skill provider + panel route)
src/core/           the only place allowed to touch fs/db: identity → resolve → read → write → reconcile
src/store/          pure DAO: schema v4 / ledger / transactions / single connection factory
src/tool-catalog.mjs single source of truth for the tool matrix
src/panel/          panel-only pipeline (scan / confirm / task / import)
skills/worldbook/   concise agent guide
scripts/            migration, build, syntax check (published with the bundle)
test/               equivalence + acceptance + migration suites
```

## License

GNU Affero General Public License v3.0 or later (**AGPL-3.0-or-later**). See [`LICENSE`](LICENSE) for the full text.

Using the plugin to create your own works — including works you sell — does not make those works subject to the AGPL.
What the license governs is **distributing the plugin or a modified version**, and **letting third parties use it over a network**
(section 13). If you do either, provide the Corresponding Source as the license requires.
