# Worldbook assistant · dsh-worldbook

A DeepSeek Harness (DSH) plugin that turns conversations and source material into a **browsable, traceable**
worldbuilding compendium.

English | [中文](README.zh.md)

> **Breaking release (2.1.0)**: neither the tool surface nor the database layout is compatible with 2.0.
> The old single `worldbook` tool (49 actions) and the schema v3 database are no longer recognised.
> Uninstall the old bundle first and run the migration script once — see [`安装说明.md`](安装说明.md).

## The problem

Worldbuilding rots in three places: the material is buried in chat logs, a change in one place is forgotten in
another, and nobody can tell the user's own words from what the model invented. This plugin makes the setting
itself plain text, and derives everything else from it:

```
大肥鱼仓库/                    ← source material you drop in (read only)
大肥鱼工作室/工作区/设定条目/     ← one .txt per setting entity (the only source of truth)
大肥鱼工作室/工作区/设定条目.db   ← index: which file, which lines, plus the revision ledger
大肥鱼工作室/成品/              ← products: 世界书.html / .json / mind map / graph / timeline
```

- **Body text is always read from the .txt**, never assembled from the database. Delete the database and no
  setting is lost.
- **The .txt is written before the ledger**: a crash in between only leaves the index stale (`INDEX_STALE`),
  and the next read repairs it.
- **The ledger lives in the database** (`revisions`) with before/after and a mandatory `reason`; `reset` never
  deletes it.

## Install

```bash
# npm (recommended)
dsh plugin add dsh-worldbook

# local directory (while developing)
dsh plugin add /path/to/dsh-worldbook

# or: Settings → Plugins → Add plugin → pick the directory
```

Takes effect in a **new session**. No CLI, no install scripts, no runtime dependencies.

## Ten tools

| Tool | What it does |
|---|---|
| `wb_read` | Read one entry by line range with a watermark (entry · file:lines · rev · chars); beyond 6000 chars it returns `nextRange` |
| `wb_search` | `mode:content` searches body text (field, lines, snippet); `mode:index` browses the entry list |
| `wb_write` | `create/update/section` writes, `move` renames or recategorises, `variant` records a parallel idea |
| `wb_delete` | Soft delete into `草稿/.已删/`; recreating the same name reuses the original sid |
| `wb_append` | Chunked append, at most 2000 characters per chunk |
| `wb_export` | `html/json/markdown`, returns the path only and never touches an existing product when validation fails |
| `wb_mindmap` | `html/mermaid/freemind/md/json` |
| `wb_graph` | 16 core relations plus free domain labels; `query/link/unlink/stats/export/rebuild-mentions` |
| `wb_evolution` | Timeline from the ledger, source events and variants: 萌发 / 扩充 / 定型 |
| `wb_validate` | Deterministic checks and a work order; semantic judgement stays with the agent |

## Entry document

```markdown
# 天使
简介：One sentence saying what this setting is.
详情：Several paragraphs: the rule, its limits, its consequences.
用户原文：
大肥鱼仓库/投递/稿子.txt#12-20
> The user's own words (quoted)
AI 补充：
整理：Restated as a rule, no new mechanics introduced.
## 生理结构
简介：A child facet of the same entity.
详情：……
用户原文：
大肥鱼仓库/投递/稿子.txt
```

The file name carries the category: `种族与生命｜种族｜天使.txt` (separator is the **full-width** vertical
bar). One entity per file; facets are `##` child blocks, with no limit on how many.

## Three guarantees

1. **No silent overwrite**: updating an existing entry requires `baseRev`, and a content hash mismatch returns
   `REV_CONFLICT` plus a three-way diff under `工作区/工作日志/冲突/`.
2. **No broken files**: every name segment is sanitised (rejects `/ \ : * ? " < > |`, the full-width bar,
   control characters, `..`, trailing dots and Windows reserved names) and every write is prefix-checked with
   `path.resolve`. Unparsable files are never overwritten.
3. **No group leak**: group bindings live in the plugin data directory (not the workspace, where the agent could
   edit them). Crossing groups returns `GROUP_FORBIDDEN`, never an empty result.

## Groups

A group is one task's corpus. `00` is the default group (directories are the root); other groups live under
`设定条目/<dir>/` and directories are created **lazily on first write**. A session is bound to exactly one group;
with a single group the first call auto-binds and warns, with several groups a human picks in the panel.

## Feature switches

`工作区/工作日志/features.json`:

```json
{ "read": true, "search": true, "write": true, "delete": true, "append": true,
  "export": true, "mindmap": true, "graph": false, "evolution": false, "validate": false }
```

A disabled tool returns `FEATURE_DISABLED` and names the switch to turn on.

## Migrating a 2.0 database

```bash
node scripts/migrate-2.1.0.mjs --workspace <workspace> --dry-run   # report only; old db and .txt untouched
node scripts/migrate-2.1.0.mjs --workspace <workspace>             # switches only after the shadow check passes
```

The old database is read-only throughout (byte-identical afterwards, then renamed `.bak-{ts}`); the ledger is
imported with its original `rev` and recomputed 16-hex `entry_key`s. Exit codes: 0 ok / 1 validation failed
(nothing switched) / 2 precondition unmet / 4 empty workspace.

## Compatibility

| Item | Requirement |
|---|---|
| DSH | `>=0.2.0` |
| Node | `>=22.5.0` (`node:sqlite` `DatabaseSync`) |
| Runtime dependencies | **none** |

> **Pre-release hosts work too**: DSH evaluates `engines.dsh` with `includePrerelease` (that is the
> behaviour in dsh-market's `verify.js` / `discovery-compatibility.js`), so a build like `0.2.2-rc.3`
> does satisfy `>=0.2.0`. Different rule for ordinary **peerDependencies** ranges: those need an explicit
> prerelease branch (`|| >=0.2.0-rc.1 <0.3.0-0`). This plugin has no dependencies, so it does not apply.

## Tests

```bash
node test/run.mjs                  # every suite (exits 3 when nothing is selected)
node test/run.mjs --batch R2       # one batch
WB_SAMPLE_WORKSPACE=<2.0 workspace> node test/run.mjs --suite 迁移
```

`test-results.json` records `layer / kind / status / pass` per suite.

## Layout

```
index.js            registration and forwarding only (ten tools + the skill provider)
src/core/           the only place allowed to touch fs/db: identity → resolve → read → write → reconcile
src/store/          pure DAO: schema v4 / ledger / transactions / the single connection factory
src/                ported pure functions: shortdoc / render / mindmap / adapters / share-split
skills/worldbook/   the agent-facing guide
scripts/            migration script (not published)
test/               equivalence + acceptance + migration suites
```

## License

MIT.
