# DSH-buildwordbook

[![CI](https://github.com/Yukikaze10086/dsh-buildwordbook/actions/workflows/ci.yml/badge.svg)](https://github.com/Yukikaze10086/dsh-buildwordbook/actions/workflows/ci.yml)
[![License: AGPL v3](https://img.shields.io/badge/license-AGPL--3.0--or--later-blue.svg)](LICENSE)
![Node](https://img.shields.io/badge/node-%E2%89%A524.9-3c873a)
![DSH](https://img.shields.io/badge/dsh-%E2%89%A50.2.0-6f9bff)

[简体中文](README.md) | English

A DeepSeek Harness (DSH) plugin that turns conversations and source material into a **browsable, traceable worldbuilding compendium**.

## Positioning

`dsh-buildwordbook` is a **workspace + toolchain**, not a chat-only prompt pack.

- The setting itself is plain text: one entry = one `.txt` file.
- SQLite is an index and revision ledger, never the source of truth.
- HTML / JSON / mind map / knowledge graph are derived artifacts.
- Every write has a reason, a revision, and a source anchor.

It is for people maintaining a long-lived setting library across novels, campaigns, games, or shared worldbuilding projects.

## What it can do

- **Write and maintain entries**: create / update / section / append / variant / move / merge / archive, with `baseRev` conflict checks.
- **Keep provenance**: `用户原文` must point to confirmed sources; two-phase gate requires a covering draft before claiming a source.
- **Group by work**: group-first workspace, one `设定.db` per group, default group `未分组` also has its own folder.
- **Search and inject**: full-text search, index listing, on-demand brief packs for a scene or entity.
- **Build a knowledge graph**: 16 relation types, relationship queries, graph export, optional evolution timeline.
- **Export deliverables**: self-contained HTML, JSON, Markdown, mind map, graph.
- **Panel workflow**: import material, confirm sources, generate a task book, export products; the agent writes through the tools.

## What it cannot do

- It cannot decide which sources are authoritative for you; source confirmation is a human step in the panel.
- It cannot guarantee semantic truth or canon consistency; it guarantees structure, provenance, and traceability.
- It does not write a novel or generate a whole setting from nothing; it organizes and derives what you give it.
- It does not edit user material in place; intake is copied into the workspace.
- It does not replace review: `wb_validate` checks deterministic rules, not whether a setting is a good idea.

## Workspace layout (v2)

```text
大肥鱼仓库/
├── 未分组/                      ← default group
│   ├── 投递/
│   └── 分享链接/链接清单.txt
└── <group>/
    ├── 投递/
    └── 分享链接/链接清单.txt

大肥鱼工作室/
├── .wb/                         ← global: features / panel settings / layout / registry
├── 未分组/
│   ├── 设定/*.txt               ← source of truth
│   ├── 设定.db                  ← index + ledger
│   ├── 成品/                    ← book / mind map / graph / timeline
│   └── 工作区/
│       ├── 草稿/
│       ├── 回收站/
│       ├── 任务书.md
│       ├── 清单.json
│       └── 来源清单.json
└── <group>/                     ← same shape as 未分组
```

## Upgrading from 2.0.0 (back up first)

- The 2.0 package name was `@local/dsh-worldbook` / `dsh-worldbook`; **2.1 is `dsh-buildwordbook`**, and the repository is `dsh-buildwordbook`.
- Back up `大肥鱼仓库/`, `大肥鱼工作室/`, and the plugin data directory (`bindings.json`, `panel-settings.json`, tickets, keys) before upgrading.
- **Uninstall the old 2.0 bundle first, then install 2.1.** Running both registers duplicate `wb_*` tools, the `worldbook` skill, and `/api/worldbook`.
- Old workspaces are not migrated automatically. Run `scripts/relayout-v2.mjs --dry-run`, review the report, then `--apply`; migration is copy-based and leaves the source workspace untouched.

## Install

```bash
# from GitHub (recommended during beta)
dsh plugin add github:Yukikaze10086/dsh-buildwordbook

# or install a local checkout
dsh plugin add /absolute/path/to/dsh-buildwordbook
```

Or download the beta zip from the [latest release](https://github.com/Yukikaze10086/dsh-buildwordbook/releases/tag/v2.1.1), extract it, and add the extracted plugin folder from **Plugins → Add plugin**.

> Uninstall the old 2.0 bundle first. Old and new bundles register the same `wb_*` tool names.

## Quick start

1. Open the right-side **世界书助手** panel and click **检查工作区**.
2. Drop material into `大肥鱼仓库/<group>/投递/` or use **智能导入**.
3. Generate the source list, confirm the sources that count, then generate the task book.
4. Let the agent write entries with `wb_write`.
5. Run `wb_validate`, then `wb_export_book` to produce `成品/世界书.html`.

## Compatibility and quality

| Runtime | Version |
|---|---|
| Node | >= 24.9.0 |
| DSH | >=0.2.0 |

- Zero runtime dependencies (Node built-ins + `node:sqlite`)
- 2.1.1: **55 suites / 2,670 assertions / 3 skipped, all green**; the release tarball now uses npm's required single `package/` root
- Same-corpus 2.0 vs 2.1 product comparison: `summary/detail/sources/children` differences = 0

## Documentation

| Reader | Start here |
|---|---|
| Humans (Chinese) | [`插件说明.md`](插件说明.md) · [`常见问题.md`](常见问题.md) |
| Agents / automation | [`AGENTS.md`](AGENTS.md) · [`skills/worldbook/SKILL.md`](skills/worldbook/SKILL.md) |
| Design and guards | [`docs/`](docs) |
| Changelog | [`CHANGELOG.md`](CHANGELOG.md) |

## Feedback and support

- **GitHub Issues**: <https://github.com/Yukikaze10086/dsh-buildwordbook/issues>
- **QQ group**: **1033522020** (search the group number in QQ; beta questions, usage, feature requests)
- Please include: DSH version, plugin version, `wb_status` receipt, reproduction steps

## Roadmap

_No roadmap entries yet._

## License

[AGPL-3.0-or-later](LICENSE).


