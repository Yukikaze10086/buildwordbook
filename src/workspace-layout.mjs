// 工作区布局：所有目录名的**唯一真相**。
// 设计说明、历史取舍与踩过的坑见 docs/代码解析.md#src-workspace-layout

import fs from 'node:fs'
import path from 'node:path'

/* ------------------------------ 仓库（投料侧） ------------------------------ */
export const REPO_DIR_NAME = '大肥鱼仓库'
export const REPO_INBOX_NAME = '投递'
export const REPO_LINKS_DIR_NAME = '分享链接'
export const LINKS_FILE_NAME = '链接清单.txt'
export const README_FILE_NAME = '说明.md'

/* ------------------------------ 工作室（产物侧） ------------------------------ */
export const STUDIO_DIR_NAME = '大肥鱼工作室'
/**
 * 工作室下的三件套（2026-12-02 改名 + 补回收站）：
 *
 *   创作台/   ← 以前叫「工作区」（和"会话工作区"这个更大的概念重名，最容易误读）
 *   成品库/   ← 以前叫「成品」
 *   回收站/   ← 新增；以前软删塞在 `创作台/草稿/.已删/`，藏在 4 层目录里没人找得到
 *
 * **旧名一律保留为别名**（`pickDir` 先看新名再回退旧名）：老工作区不迁移也能继续用，
 * 迁移脚本只是把目录改成新名字，不是"必须做的一步"。
 */
export const WORKBENCH_DIR_NAME = '创作台'
export const RESULTS_DIR_NAME = '成品库'
export const TRASH_ROOT_DIR_NAME = '回收站'
/** 2.2 及以前的目录名（只用于"盘上是哪个"的判定，不再作为新目录名写出）。 */
export const LEGACY_WORKBENCH_DIR_NAME = '工作区'
export const LEGACY_RESULTS_DIR_NAME = '成品'
export const DOCS_DIR_NAME = '设定条目'
export const TEMP_DOCS_DIR_NAME = '草稿'
/** 拆解草稿的子目录（以前惰性建，现在布局里显式给出来）。 */
export const SPLIT_DIR_NAME = '拆解'
export const LOG_DIR_NAME = '工作日志'
export const TASK_FILE_NAME = '任务书.md'
export const USAGE_FILE_NAME = '使用说明.md'

/* ------------------------------ 库与日志 ------------------------------ */
export const STORE_FILE_NAME = '设定条目.db'
/** 迁移脚本的旁路库名（切换前它才是新库）。 */
export const MIGRATED_STORE_FILE_NAME = '设定条目.v4.db'
export const FEATURES_FILE_NAME = 'features.json'
export const CODEBOOK_FILE_NAME = 'codebook.json'
export const CONFLICT_DIR_NAME = '冲突'
export const LEDGER_EXPORT_DIR_NAME = '台账导出'

/* ------------------------------ 草稿三件套 ------------------------------ */
export const REJECT_DIR_NAME = '_拒收'
export const TRUNCATE_DIR_NAME = '截断抢救'
/**
 * 软删回收站。**必须在 `设定条目/` 之外**（施工 A-21）：
 * 放进 `设定条目/` 会被下次对账当成新条目复活。
 *
 * 2026-12-02 起它是工作室下的顶层目录 `回收站/`（以前是 `草稿/.已删/`）；
 * `LEGACY_TRASH_DIR_NAME` 只用于把旧工作区认出来。
 */
export const TRASH_DIR_NAME = TRASH_ROOT_DIR_NAME
export const LEGACY_TRASH_DIR_NAME = '.已删'

/* ------------------------------ 成品名 ------------------------------ */
export const RESULTS_BOOK_HTML = '世界书.html'
export const RESULTS_BOOK_JSON = '世界书.json'
export const RESULTS_MINDMAP_HTML = '世界书思维导图.html'
export const RESULTS_MINDMAP_MD = '世界书思维导图.md'
export const RESULTS_MINDMAP_JSON = '世界书思维导图.json'
export const RESULTS_GRAPH_HTML = '知识图谱.html'
export const RESULTS_EVOLUTION_MD = '演变时间线.md'
export const EXPORT_FILES_DIR_NAME = '导出文件'
export const AI_LIBRARY_DIR_NAME = 'AI文库'
/** 仓库里不参与采集的控制文件。 */
export const CONTROL_FILES = new Set([
  LINKS_FILE_NAME,
  '链接.txt',
  '外部链接.txt',
  README_FILE_NAME,
  'inventory.json',
])

/** 默认组的目录名：空串 = 各层根目录，**永不新建目录**（D-26）。 */
export const DEFAULT_GROUP_DIR = ''

export function resolveRepoDir(cwd, repoDir) {
  const name = repoDir && String(repoDir).trim() ? repoDir : REPO_DIR_NAME
  return path.isAbsolute(name) ? name : path.resolve(cwd, name)
}

export function resolveStudioDir(cwd, studioDir) {
  const name = studioDir && String(studioDir).trim() ? studioDir : STUDIO_DIR_NAME
  return path.isAbsolute(name) ? name : path.resolve(cwd, name)
}

/**
 * 在一个父目录下选目录：**先看新名，再回退旧名**，都没有就返回新名（等着被创建）。
 * 只做 `existsSync`，不建目录 —— 所以 `layoutPaths()` 仍是"只算不建"。
 */
function pickDir(base, name, legacyName = null) {
  const next = path.join(base, name)
  if (fs.existsSync(next)) return next
  if (legacyName) {
    const legacy = path.join(base, legacyName)
    if (fs.existsSync(legacy)) return legacy
  }
  return next
}

/**
 * 算出工作区的全部路径。**只算，不建**——建目录一律走 ensureGroupDirs（惰性）。
 */
export function layoutPaths({ cwd, repoDir, studioDir, linksFile } = {}) {
  if (!cwd) throw new Error('layoutPaths 需要 cwd')
  const root = path.resolve(cwd)
  const repo = resolveRepoDir(root, repoDir)
  const studio = resolveStudioDir(root, studioDir)
  const workbench = pickDir(studio, WORKBENCH_DIR_NAME, LEGACY_WORKBENCH_DIR_NAME)
  const logs = path.join(workbench, LOG_DIR_NAME)
  const docs = path.join(workbench, DOCS_DIR_NAME)
  const tempDocs = path.join(workbench, TEMP_DOCS_DIR_NAME)
  const results = pickDir(studio, RESULTS_DIR_NAME, LEGACY_RESULTS_DIR_NAME)
  const exportFiles = path.join(results, EXPORT_FILES_DIR_NAME)

  return {
    cwd: root,
    repo,
    studio,
    linksFile: linksFile ? path.resolve(root, linksFile) : path.join(repo, LINKS_FILE_NAME),

    // 仓库
    repoInbox: path.join(repo, REPO_INBOX_NAME),
    linksDir: path.join(repo, REPO_LINKS_DIR_NAME),

    // 工作区
    workbench,
    docs,
    tempDocs,
    split: path.join(tempDocs, SPLIT_DIR_NAME),
    reject: path.join(tempDocs, REJECT_DIR_NAME),
    truncate: path.join(tempDocs, TRUNCATE_DIR_NAME),
    /**
     * 回收站：新布局在工作室下（`回收站/`）；旧布局在 `草稿/.已删/`。
     * 两边都存在时以新布局为准（迁移脚本会把旧的搬过来）。
     */
    trash: (() => {
      const next = path.join(studio, TRASH_ROOT_DIR_NAME)
      if (fs.existsSync(next)) return next
      const legacy = path.join(tempDocs, LEGACY_TRASH_DIR_NAME)
      return fs.existsSync(legacy) ? legacy : next
    })(),

    // 工作日志
    logs,
    conflicts: path.join(logs, CONFLICT_DIR_NAME),
    ledgerExports: path.join(logs, LEDGER_EXPORT_DIR_NAME),
    features: path.join(logs, FEATURES_FILE_NAME),
    codebook: path.join(logs, CODEBOOK_FILE_NAME),

    // 库
    store: path.join(workbench, STORE_FILE_NAME),
    migratedStore: path.join(workbench, MIGRATED_STORE_FILE_NAME),

    // 成品
    results,
    exportFiles,
    aiLibrary: path.join(exportFiles, AI_LIBRARY_DIR_NAME),
    resultsBookHtml: path.join(results, RESULTS_BOOK_HTML),
    resultsBookJson: path.join(results, RESULTS_BOOK_JSON),
    resultsMindmapHtml: path.join(results, RESULTS_MINDMAP_HTML),
    resultsMindmapMd: path.join(results, RESULTS_MINDMAP_MD),
    resultsMindmapJson: path.join(results, RESULTS_MINDMAP_JSON),
    resultsGraphHtml: path.join(results, RESULTS_GRAPH_HTML),
    resultsEvolutionMd: path.join(results, RESULTS_EVOLUTION_MD),

    // 文档
    task: path.join(studio, TASK_FILE_NAME),
    usage: path.join(root, USAGE_FILE_NAME),
  }
}

/**
 * 组 → 五条路径。组是**任务批次**（D-22），组目录名建组时固定，改 `groups.name` 不动磁盘。
 * @param {object} paths layoutPaths() 的结果
 * @param {{gid: string, dir?: string}} group `dir=''` 就是默认组
 */
export function groupDirs(paths, group) {
  const raw = group?.dir == null ? DEFAULT_GROUP_DIR : String(group.dir)
  const sub = raw.trim()
  if (!sub) {
    return { gid: group?.gid ?? '00', dir: '', inbox: paths.repoInbox, links: paths.linksDir, docs: paths.docs, tempDocs: paths.tempDocs, results: paths.results }
  }
  return {
    gid: group?.gid ?? '00',
    dir: sub,
    inbox: path.join(paths.repoInbox, sub),
    links: path.join(paths.linksDir, sub),
    docs: path.join(paths.docs, sub),
    tempDocs: path.join(paths.tempDocs, sub),
    results: path.join(paths.results, sub),
  }
}

function mkdirp(dir) {
  if (fs.existsSync(dir)) return false
  fs.mkdirSync(dir, { recursive: true })
  return true
}

/**
 * 某个组的回收站目录：`<回收站>/<组目录>/`（默认组就是回收站根）。
 *
 * 以前 remove.mjs 自己拼 `草稿/.已删/<组>`，于是"回收站放哪"在布局模块之外又有一份真相。
 */
export function trashDirOf(paths, group) {
  const sub = String(group?.dir ?? '').trim()
  return sub ? path.join(paths.trash, sub) : paths.trash
}

/**
 * 惰性建组目录：**只有真的要往里写**的时候才调用（验收 30/31）。
 * 默认组（dir='')不建任何目录，因为它的目录就是根。
 */
export function ensureGroupDirs(paths, group) {
  const target = groupDirs(paths, group)
  const created = []
  if (!target.dir) return { ...target, created }
  for (const key of ['inbox', 'links', 'docs', 'tempDocs', 'results']) {
    if (mkdirp(target[key])) created.push(target[key])
  }
  return { ...target, created }
}

export const LINKS_TEMPLATE = [
  '# 世界书助手 · 网页链接',
  '# 一行一个链接；以 # 开头的行会被忽略。',
  '# 示例（把 xxxxxxxx 换成你自己的分享 id，再删掉这一行前面的 # ）：',
  '# https://chat.deepseek.com/share/xxxxxxxxxxxxxxxx',
  '',
].join('\n')

/**
 * 把工作区整理成标准布局。**幂等**：连点多次结果一致，已存在的一律不动。
 *
 * 2.1 只做"默认组（根）该有的东西"：不建任何组子目录（验收 30）。
 * 组子目录由 ensureGroupDirs 在首次投料/导出时惰性创建。
 */
export function ensureWorkspaceLayout({ cwd, repoDir, studioDir, linksFile, writeTemplates = true } = {}) {
  const paths = layoutPaths({ cwd, repoDir, studioDir, linksFile })
  const created = []
  const warnings = []

  const dirs = [
    paths.repo,
    paths.repoInbox,
    paths.linksDir,
    paths.studio,
    paths.workbench,
    paths.docs,
    paths.tempDocs,
    paths.split,
    paths.reject,
    paths.truncate,
    paths.logs,
    paths.conflicts,
    paths.ledgerExports,
    paths.results,
    paths.exportFiles,
    // 回收站是工作室下的顶层目录（以前藏在 草稿/.已删/）
    paths.trash,
  ]
  for (const dir of dirs) if (mkdirp(dir)) created.push(dir)

  if (writeTemplates) {
    if (!fs.existsSync(paths.linksFile)) {
      try {
        fs.writeFileSync(paths.linksFile, LINKS_TEMPLATE, 'utf8')
        created.push(paths.linksFile)
      } catch (error) {
        warnings.push(`写链接清单失败：${error.message}`)
      }
    }
  }

  return { ok: warnings.length === 0, paths, created, warnings }
}

/** 相对路径（给回执/水印用）：尽量显示成 `大肥鱼工作室/…`。 */
export function relativeToWorkspace(paths, file) {
  if (!file) return ''
  return path.relative(paths.cwd, file).split(path.sep).join('/')
}
