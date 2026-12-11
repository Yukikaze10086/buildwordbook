# 世界书助手 · dsh-buildwordbook

[![CI](https://github.com/Yukikaze10086/dsh-buildwordbook/actions/workflows/ci.yml/badge.svg)](https://github.com/Yukikaze10086/dsh-buildwordbook/actions/workflows/ci.yml)
[![License: AGPL v3](https://img.shields.io/badge/license-AGPL--3.0--or--later-blue.svg)](LICENSE)
![Node](https://img.shields.io/badge/node-%E2%89%A524.9-3c873a)
![DSH](https://img.shields.io/badge/dsh-%E2%89%A50.2.0-6f9bff)

简体中文 | [English](README.en.md)

DeepSeek Harness（DSH）插件：把对话与资料整理成一份**可查阅、可溯源、可修订、可导出**的世界观设定书。

## 自身定位

`dsh-buildwordbook` 是**工作区 + 工具链**，不是一段聊天提示词。

- 设定本身是纯文本：一条设定 = 一个 `.txt` 文件；
- SQLite 只做索引与台账，**不是真相**；
- HTML / JSON / 思维导图 / 知识图谱都是派生物；
- 每次写入都有 `reason`、修订版本与来源定位。

它适合长期维护同一套设定库的人：写长篇小说、跑团、做游戏世界观，或多人共享一个世界观项目。

## 它可以做什么

- **写与维护条目**：create / update / section / append / variant / move / merge / archive，带 `baseRev` 冲突检查。
- **保留溯源**：`用户原文` 必须指向已确认来源；两段式闸门要求先有覆盖同区间的拆解草稿。
- **按作品分组**：组优先工作区，每个组一个 `设定.db`；默认组 `未分组` 也有自己的文件夹。
- **检索与注入**：全文搜索、索引浏览、按场景/实体生成 `wb_brief` 注入包。
- **知识图谱**：16 类关系、关系查询、图谱导出、可选的演变时间线。
- **导出成品**：自包含 HTML、JSON、Markdown、思维导图、知识图谱。
- **面板工作流**：导入语料、确认来源、生成任务书、导出成品；写条目的动作由 agent 走工具完成。

## 它不能做什么

- 不能替你判断哪些来源算数；来源确认是面板里的人工步骤。
- 不能保证“设定在语义上一定正确/不自相矛盾”；它保证结构、来源与可追溯性。
- 不会凭空写出一整本设定；它负责组织、校验与派生你提供的内容。
- 不会原地修改用户投料；导入是复制进工作区。
- 不替代人工 review：`wb_validate` 只做确定性检查，不判断“这个设定好不好”。

## 工作区结构（v2）

```text
大肥鱼仓库/
├── 未分组/                      ← 默认组
│   ├── 投递/
│   └── 分享链接/链接清单.txt
└── <组>/
    ├── 投递/
    └── 分享链接/链接清单.txt

大肥鱼工作室/
├── .wb/                         ← 全局：features / 面板设置 / layout / 组注册表
├── 未分组/
│   ├── 设定/*.txt               ← 唯一真相
│   ├── 设定.db                  ← 索引 + 台账
│   ├── 成品/                    ← 世界书 / 导图 / 图谱 / 时间线
│   └── 工作区/
│       ├── 草稿/
│       ├── 回收站/
│       ├── 任务书.md
│       ├── 清单.json
│       └── 来源清单.json
└── <组>/                        ← 与未分组同构
```

## 从 2.0.0 升级（务必先备份）

- 2.0 的包名是 `@local/dsh-worldbook` / `dsh-worldbook`；**2.1 起改为 `dsh-buildwordbook`**，仓库名是 `dsh-buildwordbook`。
- 升级前请备份：`大肥鱼仓库/`、`大肥鱼工作室/`，以及插件数据目录（`bindings.json`、`panel-settings.json`、写票、钥匙）。
- **先卸载 2.0 的旧 bundle，再安装 2.1**；新旧同时启用会重复注册 `wb_*`、`worldbook` 技能与 `/api/worldbook`。
- 旧工作区不会自动迁移。先跑 `scripts/relayout-v2.mjs --dry-run` 看报告，确认后再 `--apply`；迁移是复制式，源工作区不变。

## 安装

```bash
# 从 GitHub 安装（内测推荐）
dsh plugin add github:Yukikaze10086/dsh-buildwordbook

# 或安装本地目录
dsh plugin add /绝对路径/dsh-buildwordbook
```

也可以从 [最新 Release](https://github.com/Yukikaze10086/dsh-buildwordbook/releases/tag/v2.1.1) 下载内测 zip，解压后从 **插件 → 添加插件** 选择解压出的插件目录。

> 升级前先卸载 2.0 的旧 bundle；新旧并存会重复注册同名 `wb_*` 工具。

## 五分钟上手

1. 打开右侧栏「世界书助手」，点 **检查工作区**。
2. 把资料放进 `大肥鱼仓库/<组>/投递/`，或用 **智能导入**。
3. 生成清单，勾选并确认来源，生成任务书。
4. 让 agent 通过 `wb_write` 写条目。
5. `wb_validate` 后 `wb_export_book`，成品在 `成品/世界书.html`。

## 兼容与质量

| 运行时 | 版本 |
|---|---|
| Node | >= 24.9.0 |
| DSH | >=0.2.0 |

- 零运行时依赖（Node 内置模块 + `node:sqlite`）
- 2.1.1：**55 套件 / 2,670 断言 / 3 skip，全绿**；发布包改为 npm 规范的单一 `package/` 顶层目录
- 同语料 2.0 / 2.1 成品对比：`summary/detail/sources/children` 差异 = 0

## 文档

| 读者 | 先读 |
|---|---|
| 人（安装 / 使用 / 排错） | [`插件说明.md`](插件说明.md) · [`常见问题.md`](常见问题.md) |
| agent / 自动化 | [`AGENTS.md`](AGENTS.md) · [`skills/worldbook/SKILL.md`](skills/worldbook/SKILL.md) |
| 设计与守卫 | [`docs/`](docs) |
| 变更记录 | [`CHANGELOG.md`](CHANGELOG.md) |

## 反馈与支持

- **GitHub Issues**：<https://github.com/Yukikaze10086/dsh-buildwordbook/issues>
- **QQ 群**：**1033522020**（在 QQ 里搜索群号加入；内测问题、使用交流、需求反馈）
- 提问时请带上：DSH 版本、插件版本、`wb_status` 回执、复现步骤

## 预期更新路线

_暂未公布路线图。_

## 许可

[AGPL-3.0-or-later](LICENSE)。


