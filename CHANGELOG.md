# 变更记录

## 2.1.1（未发布）

### 2026-12-12 · 市场收录修复：npm 包结构合规

- **发布包结构（市场 PR #21645 `held: author` 的直接原因）**：`scripts/pack-package.mjs` 手写的
  ustar 之前**没有 `package/` 顶层目录**，`package.json` / `dist/` / `locale/` 全部平铺在包根。
  npm/pnpm 解包按 `strip:1` 剥第一段，于是装出来是塌的——实测 `pnpm add` 能装上，
  但 `src/core/*` 变成 `core/*`、`dist/index.mjs` 变成 `index.mjs`、`locale/zh.json` 变成 `zh.json`，
  插件在加载期才崩。现已改为单一 `package/` 顶层目录。
- **中文长路径被切坏**：同一个 `header()` 用 `Math.min(value.length, 100)`（字符数）拷进 100 **字节**
  的名字字段，超出 100 字节的路径从 UTF-8 字符中间被切断（旧包里满地 `docs/代码\346`）。
  现按 ustar 规则拆 `name ≤100B` + `prefix ≤155B`，按 `/` 切、不跨字符；**放不下直接抛错**，
  不再静默截断。
- **打完自校验**：回读 gzip 后逐条核对顶层前缀、UTF-8 合法性、反斜杠/`..`/绝对路径、禁入项、
  条目数与清单一致；任一不合格删产物并 `exit 1`。
- **npm-packlist 对齐**：根目录 `readme/license/licence/copying/notice` 一律入包；
  `.git` / `.npmrc` / `node_modules` / `package-lock.json` / `.gitignore` / `.npmignore` /
  `.DS_Store` / 编辑器垃圾为硬排除；`package.json` 排在第一条 header（兼容只读首头的解包器）。
- **验证**：`pnpm add file:…tgz` 实装通过（186 文件，`dist/`、`locale/`、中文文档名全部就位）；
  55 套件 / 2670 断言 / 3 skip 全绿。

## 2.1.0（未发布；已由 2.1.1 取代）

### 2026-12-12 · 升级提醒与 client 修复

- **2.0 → 2.1 升级提醒**：2.0 的包名是 `@local/dsh-worldbook` / `dsh-worldbook`，2.1 起改为
  `dsh-buildwordbook`；升级前必须备份 `大肥鱼仓库/`、`大肥鱼工作室/` 与插件数据目录，
  先卸载旧 bundle，再安装新版本，避免重复注册 `wb_*` / `worldbook` / `/api/worldbook`。
- **client 半包修复**：`client.js` 模块 id 从 `buildwordbook` 改为 `dsh-buildwordbook`，
  与包名一致；`CLIENT_BUILD` / `SPLASH_VERSION` 升到 `2026-12-07.5`。修复右侧栏不显示页签。
- `r4-panel` 的模块 id 断言同步。

### 2026-12-07 · 布局 v2 路径模型（L1，未接线）

- 新增 `src/workspace-layout-v2.mjs`：**组优先**——`大肥鱼仓库/<组>/{投递,分享链接}`、
  `大肥鱼工作室/<组>/{设定,设定.db,成品,工作区}`；默认组也建文件夹（`未分组`），
  没有 `dir === ''` 特判；全局状态收进 `大肥鱼工作室/.wb/`；`未分组/投递/分享链接/设定/成品/工作区/.wb`
  为保留名。
- 新增 `src/core/groups-registry.mjs`：`.wb/groups.json` 组注册表（默认组 seed、建组/改名/归档、
  保留名与 `..` 校验、原子写）；解决"每组分库后没有中央 groups 表"的先后问题。
- 新增 `r38`（30 断言）、`r39`（16 断言）、`r40`（13 断言）：默认组/新组路径、任务书/回收站/草稿位置、保留名、
  `..` 拒绝、空工作区建目录、注册表读写/建组/改名/归档、**context v2 接线**（默认组库/路径）。
- **部分接线**：`context` 已支持 `layout: 'v2'`（`.wb/layout.json` 存在或显式指定）；`wb_groups` 的
  list/create/rename/archive 与 `wb_status.groups` 已走 v2 注册表 + 逐组库；`status{init}` 在 v2 走
  `ensureWorkspaceV2`；`layoutModeOf` 空工作区默认 v2、旧布局指纹（创作台/成品库/设定条目/工作区）仍走 v1。
  面板书列表/迁移脚本/文档下一批。
- **v2 面板流水线接线**：`groupDirsOf`/`ensureGroupDirsFor` 识别 v2；`buildTask` 目标组从注册表取、
  任务书落组内 `工作区/任务书.md`；`groupProductsOf` 按组库路径算成品；`write/fileRelOf`、`reconcile`、
  `drafts`、`export` 去掉 v2 下重复拼接 `group.dir` 的旧假设。新增 `r42`（11 断言）：
  扫描 → 确认 → 任务书 → 写条目 → 导出全部落在 `工作室/未分组/`。
- 新增 `r43`（15 断言）：建组后绑定 01，扫描/确认/任务书/写/导出全部落 `天使卷/`，`未分组/` 不串。
- 新增 `scripts/relayout-v2.mjs`：复制式 v1→v2 迁移（输入 `投递/<组>` → `<组>/投递`、输出 `创作台/设定条目` → `<组>/设定`、
  根库按组分库、条目/清单/历史引用前缀改写、注册表/layout 写入；`--dry-run`/`--apply`）。
- 用 `世界书工作区` 副本迁移出 v2 新工作区：3 组、25 条目；`wb_status` 计数正确；第三组导出 21 条；
  同一批 txt 在 2.0.0 跑 `store_init/import/verify/scan/export` 得 21 条/4 子条/9 来源/48 引用；
  2.0 与 2.1 成品逐条对比：`summary/detail/sources/children` 差异均为 0。
- **文档 v2 重写**：`AGENTS.md` 路径速查/构建/草稿/任务书/成品示例全部改为组优先；`插件说明.md` §3 工作区树重写；
  `README.md`/`README.zh.md` 目录块重写；`常见问题.md`、`安装说明.md`、`docs/守卫总表.md`、
  `skills/worldbook/SKILL.md`、`docs/代码解析.md` 同步组优先路径；`client.js` 引导与导出提示同步。
  `r16` 的 README 守卫改为断言 `未分组/设定/成品/工作区` 且不再出现 `创作台/成品库`。
  `CLIENT_BUILD` / `SPLASH_VERSION` 升到 `2026-12-07.3`。
- **2.0/2.1 全量对比**：2.1 `54 套件 / 2655 断言 / 3 skip` 全绿；2.0 逐文件跑 `29 pass / 10 fail / 1 timeout`，
  失败均为缺夹具/依赖/交互脚本（非布局回归）；同批 21 篇 txt 的 2.0/2.1 成品逐条差异 0。
  详见 `报告/2.0-vs-2.1-全量对比-2026-12-07.md`。
- **项目书 v2**：`报告/项目书-世界书助手2.1.0.md` §7.1 目录布局与数据/契约段落改为组优先路径。
- **迁移收尾**：`scripts/relayout-v2.mjs` 现按 `来源分组.json` 把链接清单拆进各组、
  按 `sources[].group` 把旧 `来源清单.json` 拆进各组 `工作区/`；旧根库/旧工作日志收进
  `.wb/legacy-db`、`.wb/legacy-logs`；递归清理空的 `创作台/成品库/回收站`。
- **新增 `r44`**（15 断言）：v2 面板路由 status / groups(create) / scan / confirm / task 全落
  `未分组/工作区`，建组落 `天使卷/{投递,设定}`。
- **工具描述与守卫路径 v2**：`src/tool-catalog.mjs` 的草稿/回收站/成品描述改为组优先；
  `core/proxy-guard.mjs`、`core/native-audit.mjs` 的受管目录标记补 `/设定/`、`/设定.db`、`/成品/`、`/工作区/`；
  `panel/pipeline.mjs`、`mindmap.mjs`、`docs-to-worldbook.mjs` 的提示路径同步。
  golden 因 `policy.entry` 文案从「设定条目/」改为「设定/」而重生成（`test/tools/regen-golden.mjs`）。
- **2.0 夹具基线**：用可用 session 重新生成 `out/test-export.zip`，`adapters-new` 10/10；复制
  `@deepseek-ai/schemastery`/`cosmokit`/`@standard-schema/spec` 到 2.0 沙箱；2.0 单文件测试从
  29/40 提到 **31/40**，剩余 8 fail + 1 timeout 均为 2.0 自身夹具/宿主依赖。
- 迁移后的 v2 工作区补验 `wb_list` / `wb_read`（第三组 21 条，`brief`/`full` 都能按组内 `设定/` 读）。
- **最终提示路径清理**：`wb_restore` 描述去掉重复的组段；`reconcile` 的 `STRUCTURE_LOST` 恢复路径、
  `sources`/`drafts` 的示例路径、`pipeline` 的绕过工具提示全部改为组优先。
- **面板描述性旧词清理**：`client.js` 的索引/台账、导出文件、权威源、features、工作区、链接清单、
  进度、条目目录等说明改为组优先；`CLIENT_BUILD` / `SPLASH_VERSION` 升到 `2026-12-07.4`。
- **修复迁移丢引用历史**：`relayout-v2.mjs` 之前只拆 `来源清单.json`，没拆 `引用历史.json`，导致 v2 组内
  `wb_sources{check}` 看不到历史来源、面板“引用”为空。现在按来源路径/URL 拆到各组，并把绝对路径
  归一化、`key` 重写为 `file:<组内相对路径>`。重迁后第三组 28 条历史来源，
  `wb_sources{check}` 返回 `status:"historical"`、`times:3`。

### 2026-12-07 · P0（契约与守门）

- **`wb_move` 旧参数归一**：`newCategory` / `newSubPath` 是 schema 与所有文档的写法，实现曾只读
  `category` / `subPath`——传旧名会得到 `NO_CHANGE + ok:true`（文件不动、看起来成功）。现在两个名字都收，
  并回 `LEGACY_ARG` 警告；`move-batch` 的每个 target 同样支持。
- **新增 `r37` 客户端动作面守卫**：从 `client.js` 抽 `send/run/produce` 的字面量动作，断言全部能被
  服务端 `coreActionOf` 或 `PIPELINE_ALIASES` 认；12-02 的 `merge_docs/export_docs` 事故不会再靠人眼。
- **新增 `scripts/check-doctor.mjs`**：接 `wb-doctor` 的只读 `preflight` 进 `verify`；检测器不在发布包时
  自动跳过，不影响用户侧安装。`doctor:contract` 仍作开发机手动检查（当前会报 6 条历史遗留，见报告）。
- **文档数字同步**：`docs/守卫总表.md` 的语法文件数 129 → 132（新增 r37 与 check-doctor）。

### 2026-12-05 · B 批（设置/分组/规范/守卫）

- **设置统一到服务侧**：客户端不再写 `localStorage`；`send('settings',{patch})` 写工作区 `settings.json`
  + 联动 `features.json` + 数据目录镜像。修掉「面板明明开着、agent 读到全关」。
- **链接与文件同组**：扫描给 `url` 条目补 `gid`（按 `来源分组.json` 归属）；导入新组时从旧组摘掉该 URL。
- **任务书按组落盘**：`任务书-<组号>-<组名>.md`，多组互不覆盖；头部新增「生效能力」「清单指纹」「任务书路径」，
  面板口径与 `features` 不一致时打 `⚠`。`phaseOf` 改认任意 `任务书*.md`。
- **清单收缩保护**：`confirm{replace:true}` 若会丢掉「正被条目引用」（台账 `times>0`）的来源 → 拒绝，需 `force:true`。
- **历史来源放行**：台账里确认过的来源即使掉出当前清单，也不再报 V9（降级为 warning）。
- **去重按组**：键从 `hash` 改 `gid｜hash`；同组内挡重复、跨组允许。
- **分组越权修复**：流水线动作的 context 不再把 `body.group` 当"要操作的组"（消除 `GROUP_FORBIDDEN`）；
  确认后按勾选条目的 `gid` 同步待执行组。
- **主语/别名校验器**：`wb_validate` 新增 `ALIAS_IN_BODY` / `ALIAS_CROSS_BODY`（正文只许一个主语）。
- **工具注册启动断言 + CLIENT_BUILD 守卫**：`r35` 钉住"19 个工具真的注册了"；`scripts/check-client-build.mjs`
  接进 `verify`/`prepack`，改了 `client.js` 不升构建号直接失败。
- **`index.js` 214 行**（预算 ≤300）：辅助函数拆到 `src/server/plugin-support.mjs`。
- **导出面裁剪**：125 个"没人引用"的导出降级为文件内私有（不删代码）；新增模块 60 个。
- **改名**：包名 `buildwordbook` → **`buildwordbook`**（npm 上旧名被占）；`cordis.patch.yml`、
  `client.js` 模块 id、`r14` 的标签页 key 同步；**浏览器 localStorage 前缀保持不变**（避免丢用户引导状态）。
  迁移：`node scripts/migrate-profile-name.mjs --apply` 改 profile 依赖键，再 `pnpm install`。
- **规范重写**：`docs/写作规则.md` → `设定文档规范`（四部分：文档格式 / 写作规则 / 题材细分 / 终止条件），
  格式取自工作区 `短文档/` 的真实文档；成人向口径落 §3.2「录信息，不写过程」。
- **测试**：46 套件 / 2517 断言全绿；`r5` 支持 `--no-build`；`r6` 精简 9 条历史/计数断言。

> ~~**版本策略（2026-12-04 用户裁决）：版本号锁死在 2.1.0**，后续改动只更新本文件与 `CLIENT_BUILD`，
> 不再升 2.1.1 / 2.2.x。~~
> **已由 2026-12-12 用户裁决撤销**：发布包结构必须重做，同一版本号下换内容会让「谁装的是哪一版」
> 无法排查，故 2026-12-12 起改为 **2.1.1**，版本号随内容走；`release.yml` 的「tag 必须等于
> package.json version」守卫随之指向 `v2.1.1`。
>
> 一轮"代码质量审计 → 全量修复 → 复检"的产出。**行为有变更**，升级前请读「行为变更」一节。
> 口径：31 个测试套件 / 2028 条断言全绿（审计前是 30 套件 / 1868 条，其中 4 条是恒真假绿）。
> 规模：67 个文件，+1222 / −5800 行（净减 4578 行）；零引用导出 56 → 3。

### 发布（2026-12-04，npm 渠道准备）

- **`scripts/check-package.mjs`**：本机没有 npm，也能按 npm 规则复算"会打进 tarball 的文件"——
  `files` 白名单（目录展开）→ 逐条 `!` 排除 → 加上 npm 永远带的 package.json / README* / LICENSE* / main；
  再校验必需项（19 个工具入口、dist、locale、DETAIL、SKILL…）、禁入项（test/、_tmp、.bak）、
  manifest 字段（license / repository / engines.dsh / dsh.bundle.patch / exports 目标存在 / icon ≤256 KiB）
  与体积。接进 `verify` 与 `prepack`，CI 与 release 都跑。
- **`.github/workflows/release.yml`**：打 `v*` tag（或手动）→ 语法/构建/全量测试/包自检 →
  校验 tag 与 `package.json#version` 一致 → `npm publish --access public --provenance`。
- **`package.json`**：补 `publishConfig.access = "public"`、`pack:check` 脚本；
  `prepack` 现在四道门（语法 → 构建 → 测试 → 包自检）。
- 实测包体：**87 个文件 / 2.18 MB**（dist 830.6 KB + src 776.3 KB + 根目录 536.7 KB）；
  开发脚本（build-dist / check-syntax / sync-doc-numbers / check-package）不进包。
- 注意：npm 渠道**还没发布**；首次发布需要 npm 账号、`NPM_TOKEN` 与一次手工 `npm publish`。
- **包名冲突（2026-12-04 实测）**：`buildwordbook` 在 npm 上已被他人占用（maintainer `hyyh`，
  最新 `0.2.4`，是另一个 SillyTavern 风格的世界书插件）。发布前必须改成 scoped 名
  （如 `@<npm用户名>/buildwordbook`）或换一个未占用的名字；改名的文件清单见交接文档 §5。

### 许可证（2026-12-03）

- **MIT → AGPL-3.0-or-later**：`LICENSE` 换成 AGPLv3 全文（34 KB，含 §13 网络条款），
  `package.json#license`、两份 README 的徽章与许可段、`插件说明.md` 同步；r3 加了
  "LICENSE 必须是全文且含 §13" 的断言。
- 原因：这个插件会被 agent 直接调用、也容易被整体搬去做闭源服务；AGPL 是唯一能要求
  "对外提供网络服务就得给源码"的主流开源许可。**不加任何附加许可/例外**（2026-12-03 用户定）。
- 边界（写进 README）：用插件创作的作品（包括拿去卖）**不**因此变成 AGPL；
  许可证约束的是"分发插件/修改版"和"让第三方通过网络使用"。
- 注意：本仓库**尚未发布**（版本仍 2.1.0），所以不存在"已发版本收回授权"的问题；
  一旦发布，那个版本就不能再收回。

### 数据与契约（2026-12-03，C 组 · I9 · I6 · I1）

> 这一批都是"界面看不出来、但会悄悄错"的问题，每条都有可执行断言（r29/r30/r31）。

- **C1 面板产出按钮不再发 2.0 动作**：`merge_docs` / `export_docs` 在 2.1 服务端不存在，点下去只会回
  「未知的面板动作」。改成 `export`（kind=book / kind=mindmap），与 `wb_export_*` 同一条 core。
- **C2 GET 快照只读**：快照走 `tolerantContext(mode:'ro')` + `buildForExport(prepareLevel:'read')`，
  只报漂移不写库；以前首屏会以 rw 打开并做写级对账。
- **C3 台账补 session_id**：`append` / `move` / `move-batch` / `merge` 的台账以前恒为 null（透传丢了），
  多会话下"谁改的"查不到；现在都从 actor 带上。
- **C4 合并保字段**：`merge` 以前丢掉子条目的「AI 补充」与「未收录」；现在按块收齐（去重）写回。
- **C5 配置白名单**：`twoPhase` 的判定从 for 循环里移出，并加进 `unknown` 白名单（以前合法配置被日志说成"忽略"）。
- **C6 排队与钥匙簿**：工作票排队项加 10 分钟 TTL（崩溃会话不再永久占位）；`unlock.json` 的读-改-写加锁
  （票簿一直有锁，钥匙簿以前没有），并给成功路径加免锁快路径。
- **C7 控制面 4/4**：`bindings.json` 与 `panel-settings.json` 也走 `controlDirOf` 的位置校验
  （以前只判"有没有 dataDir"，落在工作区里也放行 —— agent 能改自己的组绑定/开关）。
- **I9 快照一致性**：本组库快照从 `checkpoint + copyFileSync` 改成 `VACUUM INTO`（SQLite 在读事务里写一致副本，
  含 WAL）；不可用时才退回复制，并在回执里带 `SNAPSHOT_COPY_FALLBACK` 警告。
- **I6 承诺改写**：从「删库不丢条目」改为「正文可重建，**结构丢失必须可见**」：
  `reconcile` 首次重建时写 `meta.structure_lost_at` 并告警 `STRUCTURE_LOST`；`wb_status.structure = {state, lostAt}`；
  r29 重写为"正文可读 + 告警 + 记得住"，README×2 / 插件说明 / 守卫总表同步。
- **I1 别名归一（schema v6）**：新增 `aliases(group_id, alias, sid)` 表（组内唯一、`ON DELETE CASCADE`）；
  `wb_write{alias:[…]}` 只加不删、写前校验（撞名字/撞别名/格式/≤8 个）、落台账 `action:"alias"`；收回叫法走 `wb_move{action:"alias", remove:[…]}`；
  `wb_read`/`wb_resolve` **不带 category 也能按别名定位**，命中两条 → `AMBIGUOUS`；
  软删后别名不命中、恢复后回来；`wb_validate` 报 `ALIAS_CONFLICT` / `ALIAS_DANGLING`；
  schema v5 打开时自动补表升 v6，更新版本的库用新码 `SCHEMA_TOO_NEW` 拒绝。
- **测试**：r30（17 条）C 组守卫；r31（19 条）别名；r29 增 I9/I6 断言。全量 **42 套件 / 2431 断言**。

### 结构清理（2026-12-03，为公开仓库准备）

- **合并 10 个模块**（`src` 68 → 59，全程 40/40 · 2388 断言）：
  `categories → shortdoc`、`fault → envelope`、`util/{format,zip,zstd-jsonl} → util/index`、
  `subject → context`、`ir + adapters/{docx,text-export,deepseek-share} → adapters/index`、
  `store/{open,tx,ledger} → store/index`。同步改了 8 个 import 点、10 处测试按路径加载、迁移脚本。
  **不合并**：300–1000 行的 core（write/read/search/validate/graph/export）与 `tool-catalog` 三件套
  （公开工具面，1:1 映射）。
- **去掉一份手抄的角色表**：`src/panel/manifest-sources.mjs` 的 `VALID_ROLES` 改为从
  `src/source-roles.mjs` 派生（原注释自己写着"同一张表"，抄一份 → 加角色要改两处）。
- **发布包排除 11 项**（详见工作区 `报告/打包清单-2.1.0.md`）：`.bak`/`.tmp`/`.log`、4 份内部设计文档、
  2 个开发脚本；`src/server/panel-legacy.mjs.bak-before-legacy-removal`（28.8 KB）移出仓库。
  测试与代码注释**不进包也不删**：`test/` 本来就不在 `files`；代码注释被守卫按字面量断言，
  且打包器按行首 `export` 切模块，动注释等于动打包器输入。
- **GitHub 包**：新增 `.github/workflows/ci.yml`（push/PR，ubuntu + windows 双平台跑
  `check-syntax → build-dist → run.mjs`）与 `.gitattributes`（统一 LF，构建器按行首切模块）；
  两份 README 加 CI/License/Node/DSH 徽章与「从 GitHub 源码安装」；内部交接移出仓库。

### 面板外观（2026-12-03）

- **开屏（只属于插件面板）**：首次打开面板出现一层幕，文字版式（2026-12-03 用户定稿）：
  ```
  Your inspiration will sprout, intertwine, and fill me.
  你的灵感也会
             萌发、交织、填满我，
  那我也会是你的画布么？
  Will I also be your canvas?
  ```
  **英文用系统花体**（Gabriola / Segoe Script / Lucida Handwriting，`font-style:italic`）叠柔光 +
  模糊入场，做出"做梦"的感觉；**中文用屏幕黑体**（PingFang / 微软雅黑 UI Light / 思源黑体，
  22px / 1.95 / 字距 .04em）保证清晰可读；中文第二行缩进 2.6em，英文收尾行不缩进。
  **纯 CSS 画背景，零图片资源**（面板没有图片引用机制，内联一张 1.2MB 的图会把单文件
  `client.js` 翻几倍）；明暗跟随宿主主题（`--dsw-alias-*`）。看过记在本机
  （`buildwordbook:splash` + 版本戳 `SPLASH_VERSION`），换版本文案才会再出现一次；
  顶部「版本 · 构建号」双击可重看。
  **退出只有一条路**：点「开始吧 →」；整层与内层都不接点击、也不再提示"点任意处"
  （2026-12-03 用户裁决：读一读和跳过不该是同一个动作）。
- **顶部标题 = 回首页**（2026-12-03）：点「世界书助手」回到默认流程页（顺手退出单文件视图、收起待确认清单），
  与"点产品 logo 回首页"的通行习惯一致；按钮带 focus 环与「回到首页」无障碍标签。
- **新手引导可爱化**：小书灵（纯 CSS 画的）、粉橘渐变头、歪一点的步骤胶囊（带 emoji）、圆角卡片 +
  虚线边、✿ 列表点，文案改得更松快。**结构与契约不变**：`wb-modalTitle` 仍精确等于该类名、
  四枚 `wb-stepChip`、「下一步」「跳过 ✕」文案不变（r14 按类名/文案断言）。
- r14 面板渲染冒烟 75 → 95 条：开屏出现 / 五行顺序与拆行（英文打头、中文三行、收尾不缩进）/
  整层不可点（两条）/ 不再提示「点任意处」/「开始吧」/ 关掉后消失 / 版本号双击重看 /
  标题点回首页（含无障碍标签与"设置页确实离开"）。

### 发布阻断（会直接影响用户）

- **发布包补上 `src/`**：`package.json#files` 漏了它，而 `main` 的每条 import 都指向 `./src/**` ——
  走 npm 渠道装出来的插件必然 `ERR_MODULE_NOT_FOUND`，症状就是"装了没反应"。
- **面板「版本迁移」修好**：`runAction` 里引用了不存在的 `cwd`，一键升级 100% `ReferenceError`，
  且被 `catch` 吞成 `code=1`。改用 `context.paths.cwd`。
- **`prepack` 现在会跑测试**（以前只 build）；新增 `scripts/check-syntax.mjs`，`pretest` 先做全量语法检查。

### 数据安全

- **打开 2.0 旧库不再写它**：`ensureSchema` 先跑 DDL/种子再判版本，导致 v3 旧库被切成 WAL、被插入
  meta/groups，而回执还写着"旧库全程只读"。现在先判版本，旧库一行不写（已实测：表不变、`journal_mode=delete`、无 -wal/-shm）。
- **库外改动的 txt 不再被静默覆盖**：写前 `reconcile` 会把手工改动收进索引但不涨 rev，随后的 hash 守卫等于失效。
  现在"本次目标文件刚被外部改过"直接判 `REV_CONFLICT` 并生成冲突包。
- **v4 → v5 迁移**：`BEGIN IMMEDIATE`、迁移前清残留表、迁移后重建被 `DROP TABLE` 带走的
  `trg_rev_reason_not_empty`；失败按 `SQLITE_BUSY/FULL/…` 分流成 `LOCKED`/`INTERNAL_ERROR`，不再一律报"版本太旧"。
- **`withWriteTx`**：加嵌套守卫（加入外层事务而不是再 BEGIN）与 async 闭包拒绝；`inTransaction` 改进程内 WeakSet。
- **面板写入落点收口**：`cwdExplicit` 必须"登记过或本来就长成工作区"，否则 `WORKSPACE_UNRESOLVED`；
  GET 不再建目录、不再做写级对账、不再以可写模式建上下文。
- **面板建组/归档改走 `wb_groups`**（以前面板自写一份：不建目录、archive 不要 reason）。

### 工具契约与传参

- **`append` 的参数名对齐**：schema 只声明 `markdown`，实现只读 `markdown_text` —— 照 schema 调用必失败。
  现在两者都认；`wb_append` 挂回自己的 `APPEND` schema（`wb_graph` / `wb_evolution` 同理）。
- **失败回执带上 `data`**：`textOf` 只渲染 code/message/hint，`currentRev`/`conflictFile`/`draftId`/`candidates`
  全部到不了模型。现在追加一行精简 JSON（上限 800 字）。
- **`wb_read` 的正文变干净**：水印不再拼在第一行，改由 `data.watermark` 单独返回（首批会受影响的下游见「行为变更」）。
- **UID 能用**：`wb_brief` 教模型"按 displayId 调 wb_read"，但 sid 分支只认裸 sid。现在 `parseDisplayId` 生效。
- **`sid` 与 `name` 打架报 `AMBIGUOUS`**（两参指向不同条目时），同一条照常通过。
- **`fileName` 不再被吞**（以前只当"有目标"的哨兵，报 `(未给目标)`）；**参数包进 `args`** 会直接报"要平铺在顶层"。
- **`wb_restore` 的 `category` 改按 `category_id` 匹配**（以前比 `category_code`，给了分类必然找不到），并支持 `subPath`。
- **`mode` 不再被静默忽略**（工具面与面板面统一到 `action`）。
- **`required` 与描述对齐**（只补描述，不动强制集，避免打断现有调用方）。
- **警告码表 `WARNING_CODES`**：12 个自由字符串警告码有了登记表，未知码标 `unknown:true` 而不是抛错。
- **「下一步」统一 `data.next`**（`note`/`hint` 自动补别名，旧键保留）。
- **模型可见的错误指路修正**：`wb_search{status:"new"}` → `{mode:"index"}`、`wb_write{action:"move"}` → `wb_move`、
  `wb_graph{action:"link"}` → `wb_graph_link`。

### 知识图谱

- **建边防环**：反向同 core 边已存在时拒绝（`INVALID_RELATION`），对称关系不查。
- **mentions 改最长匹配**：`乙二` 不再在 `乙二纪事` 里误命中；重算前先读级对账；回执给 `skippedShortNames`。
- **`wb_validate` 开始体检关系**：非法 core / 自环与反向环 / 悬挂端点 / mentions 过期（计数对比 + 建议 rebuild）。
- **图谱导出**：加「来源」列（agent/script/user）、机器边灰显、查不到名字显示「（未收录条目）」、
  `nodes` 用 Map（O(E×N) → O(E+N)）、截断时标 `truncated`、删掉从未被调用且绕过 `assertOutDir` 的写盘分支。
- **`byCore` 不再把 `mentions` 当关系类型**；`relations.core` 加白名单 CHECK（只对新库生效）、补 `(group_id, core)` 索引。

### 思维导图与导出

- **导图锚点修好**：`href="#cat-x"` 以前全部指空（`<section class="cat">` 没有 id），golden 还把这个错误形态固化了。
  golden 已重新生成，r1 新增"每个 href 都要有落点"断言。
- **导出 HTML**：补上未闭合的 `</div>`；两处 `new Date(x).toISOString()` 改走 `safeIso`，坏时间戳显示「未知时间」而不是整页崩。
- **模板缓存带 mtime**：长驻进程里改 `templates/*.html` 现在下次渲染即生效。

### 面板

- `pipeline` 回执不再只回 3 个设置键（客户端整键覆盖会把提示词/开关冲回默认）。
- 产物路径按组计算：非默认组导出后「产出区」不再永远显示"无"。
- `counts.entries` 与 `wb_status` 同口径（含子条目），旧的"只数顶层"保留为 `topEntries`。
- 心跳加可见性守卫；`进度.json` 每次心跳少读一遍；删掉全文件无调用点的 `setSetting`。
- `FEATURE_COUPLING` 只写本次变更的能力键（不再整组重写，抹掉手改的 `features.json`）。

### 清理

- 删 4 个零 import 的孤儿模块（488 行）+ `client.legacy-2.0.js`（187KB）。
- 删 56 个零引用导出（保留 3 个诊断 API：`lockStatus` / `clearTemplateCache` / `inTransaction`）。
- `server/index.mjs` 1785 → 1109 行，2.0 兼容层拆回 `src/server/panel-legacy.mjs`（658 行，注释里指的正是它）；
  `panel-settings.mjs` 1625 → 1209 行，峰谷判定（417 行）拆成 `src/panel/offpeak.mjs`。
- 删 53 个零引用导出（56 → 3，保留 `lockStatus` / `clearTemplateCache` / `inTransaction` 三个诊断 API）。
- `NATIVE` 从手抄 13 条改为从 `PANEL_ACTIONS` 派生；`READONLY` 死表合并成一张；`PANEL_TOOL` 删 5 条零消费映射。
- 工具旧名表从"两份逐字同义"合并成一份（`impl.mjs` 从 `tool-catalog.mjs` 派生）。
- 分类旧名映射 3 份 → 1 份；`hardDeleteEntry` 与内联 SQL 去重；`pipeline.mjs` 7 条同源 import 合并。
- `.gitignore` 从"UTF-8 存了 GBK 乱码"重写（中文规则以前全部失效）；分发用的 `.rar` 移出版本控制。
- 修正 16 处指向已不存在文件的注释/提示。

### 测试

- 新增 **r16 契约守卫**：发布包可达文件覆盖、schema 非空、旧名 schema 正确、`PANEL_TOOL` 真被使用、
  **面板路由 `connection.fetch → fetch → Response` 全链路**、两处 `RETIRED` 表键一致。
- 新增 **r17 旧面板兼容**：9 个已退役动作必须回 `ACTION_RETIRED`（不是 404）、
  可对齐的旧动作必须被识别、流水线别名必须通、GET 打写动作必须被拦、裸 GET 必须仍是 2.0 快照。
  有了这套，"某个旧动作还能不能用"从"读代码猜"变成"跑一下就知道"。
- 新增 **r18 真并发写**：4 条 worker 线程 × 15 次写同一个库，断言一写不丢、无 BUSY 漏出、
  `integrity_check` 通过、主连接能看到全部写入。
- **runner 假绿护栏**：`test/run.mjs` 启动时先删旧的 `test-results.json` —— 以前 runner 在
  `loadSuites` 阶段崩溃（模块 import 抛错）时，上一次成功的结果文件会留在原地，看起来"全绿"。
  这一轮真被它骗过一次（拆文件后 `panel-legacy` 缺 import，连续三次显示 31/31）。
- 4 条恒真断言换成真断言（它们以前贡献了假绿）。
- r11 的"双上下文并发"改成**真双连接**（原来两个 context 共用一条缓存连接）。
- `test/support/plugin.mjs` 支持 `connection`/`sessions` 注入。
- `prepack` 跑测试；新增 `.editorconfig` 与全量 `node --check`。

### 行为变更（升级须知）

1. `wb_read` 的 `markdown` 只含正文，水印在 `data.watermark` —— 以前按"第 2 行才是正文"切片的调用方要改。
2. 建组会立刻建目录骨架；归档组要求 `reason`（面板侧兜底一句默认理由）。
3. GET 不再自动补目录、不再顺带对账；需要补骨架请用 `check_workspace` / `prepare_workspace`。
4. 写既有条目时，若 txt 在本插件之外被改过，会直接 `REV_CONFLICT`（以前会静默覆盖）。
5. `wb_restore` 的 `category` 现在吃分类 id/中文名（以前只吃两位分类码）。
6. **面板不再提供「查看工作区（只读）」**：面板只显示当前会话对齐的那个工作区。
   理由：随便展示别的工作区内容，会让用户据此给 agent 下错指令。
7. 设置页新增「能力开关 · 本工作区」（read/search/write/delete/append/export），
   写的是**工作区级** `features.json`，不是 profile 级的面板设置。

### 面板与文档（第二轮）- 「生成清单」的**半截圆角**修掉（那是"主按钮 + 右侧 caret"时代的遗留，现在右边没有相邻控件）。
- 工作流引导**合并成一处**：四步流程 + 一句括注（建目录是幂等的、不删文件），删掉重复的"先点检查工作区"。
- 「执行概览」里的「未刷新 / 未检测工作区」改成 flex 贴底（`margin-top:auto`），窄栏竖排同样成立。
- **删除**「查看工作区（只读）」整行 + 「跟随会话（默认）」下拉：客户端 state、`send()` 的 `viewCwd`、
  服务端 `VIEW_ONLY_ACTIONS`/`view-override` 分支、`r15-view-workspace` 套件全部移除。
- 设置页的诊断行（build / 本地面板设置 / 服务端同步）从**无条件常驻**改成默认折叠的「诊断信息」；
  `staleReasonText` 的"无响应"分支补上最可能的原因（宿主没重启 / 插件没加载）。
- `CLIENT_BUILD` bump 到 `2026-11-27.48`（用来判断浏览器里跑的是不是新客户端）。
- 新增 6 个**能力开关**（工作区级），回执照实回 `changed` / `rejected`，并提示关掉后 agent 会收到 `FEATURE_DISABLED`。
- 新增 **r19 契约守卫**：`PIPELINE_ALIASES` 每个值都必须有真实实现、`PANEL_ACTIONS` 都能被 `coreActionOf` 认、
  退役表与可用表不相交、旧名映射的目标必须是现行动作。
- `panel/pipeline.mjs` 定性为**面板独占通道**（不提供 `wb_*` 工具，因为"确认来源"是人的动作）。
- **注释清理**：把 58 个模块、65 段"设计说明 / 历史取舍 / 踩坑记录"从源码里抽到
  [`docs/代码解析.md`](docs/代码解析.md)，源码只留一句指路 + 必须留在手边的硬规则；
  文件头从 10–28 行压到 2–3 行。

### 面板请求体解析（2026-11-28 实盘修复）- **根因**：宿主把面板请求递进来时是 `Web Request` 实例、`request.body` 是 `ReadableStream`
  （`panel-requests.log` 原话：`POST body=object:ReadableStream keys=（空） parsed={}`）。
  旧代码只接受"现成对象"，于是每次请求都被当成空 body → 掉进"无 action 的快照分支" →
  回执没有 `phase` / `ready` → 「检查工作区」按钮永远不变「智能导入」、顶部永远挂"还没加载到"。
- **修法**：`readPanelBody()` 按「纯对象 → 文本/字节 → Request 的 `.json()`/`.text()` → 流 reader」逐级解析；
  只读快照也补上 `phase` / `ready` / `layout`；客户端 `wsReady` 同时认 `result.ready` / `layout.ready`
  （目录齐备即可导入，不再被 phase 一个字段否掉）；`refresh()` 不再把缺失的 phase 重置成 idle。
- **守卫**：r16 用 JSON 文本 / 字节 / query 文本 / **Web Request（ReadableStream）** 四种形态打路由，
  必须都能认出 `action=status` 且回执带 `phase`；r20 守"检查工作区之后按钮判据成立"。
- **排障留痕**：`<dataDir>/panel-boot.log`（启动标记）与 `panel-requests.log`（每个到达路由的请求，
  含 body 类型与解析结果），面板「设置 → 诊断信息」里有「自检」按钮与"上次失败"原文。

### 设置页结构与时间轴（2026-11-28 用户定版）

- **设置页从 6 张卡收成 4 张**：提示词 / 基础设置 / 高级设置 / 面板设置。
  「能力开关」「维护仓库」「诊断信息」变成**面板设置里的二级子页，默认折叠**。
- **「普通设置」重命名为「维护仓库」**（路径与维护 / 索引与台账 / 结果校验）。
- **心跳只负责"时段 + 进度"**：3 秒轮询改为 **20 秒**；时段改成本地计算（北京时间 = 本机时钟 +8，
  规则是固定表，节假日来自面板设置），1 秒节拍**不再发任何请求**。
- **刷新 / 检查工作区后重置时间轴**：执行完这两个用户指令，立刻向宿主取一次当前时段，
  并把 1 秒倒计时从这一秒重新起算（`heartbeatRef`）。
- **会话探测不再每秒重渲染**：1 秒定时器只在会话 id 真的变化时才 bump。
- 守卫：r14 断言心跳白名单不含 `ok/phase/ready/settings/…`，且不再出现"把清单写成 null"的写法；
  r4-panel 断言 4 张卡 + 面板设置里 3 个默认折叠的二级子页。

### 智能导入与拖拽（2026-11-28）

- **「组」变成容器**：一个组块里同时有「组名 / 该组的文件拖入区 / 该组的链接行」。
  「＋ 创建组」只创建"一个组块"，文件和链接都归属它，不再各自建组。
  payload 形状不变：`groups:[{name, files}]` + `links:[{url, name, group}]`，
  链接的 `group` 就是它所在组块的名字（空名两边都按"当前组"处理）。
- **拖拽由插件接管**：导入浮层打开期间，在 window **捕获段**接管
  `dragenter/dragover/dragleave/drop` —— 落在虚线框内由插件读文件进该组，
  最终由 `import` 动作复制到 `大肥鱼仓库/投递/`；落在框外给一句"请拖到框内"的提示。
  以前这些事件会被 DSH 的拖拽导入抢走，文件变成"用户输入附件"，插件一个字节都收不到。
- **删掉里程碑小标签**：「工作区就绪 / 生成清单 / 提交确认 / 条目 N 篇 / 成品已导出」。
- **服务端按条降级**：`importSources` 里"组块归组失败"（典型是同名组已归档 → createGroup 撞名）
  以前会让整批导入抛错、文件一条都不落地；现在按块/按链接记 `skipped` 并带真原因，其余照常导入。

### 分组各存各的（2026-11-28 用户裁决）

- **同名文件可以同时存在于多个组**：投料按组落到 `大肥鱼仓库/投递/<组目录>/`（组 00 仍是 `投递/` 根），
  不再靠"全库重命名去重"把第二份改成 `x-2.txt`。`groupOfFile` 本来就按这个路径形态认组，所以清单自动正确。
- **同一条链接可以同时属于多个组**：重复判定改成**按组**（只有"这一组里已经有它"才算重复），
  各组的 `urls` 都记上；`链接清单.txt` 仍是全局唯一的一张链接表（同一 URL 不重复写行）。
  清单里它**出现在两个组下面**，但仍是**一条记录、一个勾选状态**（`entry.gids`）。
- 已实测：同名 `同.txt` 同时投进甲/乙两组 → 两个目录各一份、清单两组各一行；
  同一条链接写进甲乙两组 → 0 重复、两边 section 都有、总计数仍是 1 条。
