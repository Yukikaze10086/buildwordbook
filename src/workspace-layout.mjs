// 工作区布局：所有目录名的**唯一真相**。
//
// 2.1 的裁决（施工 §1 / 更新简报 §5）：`工作区/`、`成品/`、`分享链接/`、`设定条目/`、
// `设定条目.db` **一个字都不改**；新增的是节点（草稿/工作日志/导出文件）与**组子目录**。
//
// 与 2.0 的差别（施工 §10「改后」）：
//   - 删掉全部 `legacy.*` 别名与 10 条旧名探测/自动改名规则：2.1 是破坏性版本，不做兼容壳（D-4）；
//   - 删掉状态机路径（state-paths）与 Windows ACL 修复（workspace-acl）；
//   - **组**：组 00 = 根目录（`dir=''`），其它组 = 各层下同名子目录，**惰性创建**（D-22/D-26）。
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
export const WORKBENCH_DIR_NAME = '工作区'
export const DOCS_DIR_NAME = '设定条目'
export const TEMP_DOCS_DIR_NAME = '草稿'
export const RESULTS_DIR_NAME = '成品'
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
 */
export const TRASH_DIR_NAME = '.已删'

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
export const LIBRARY_CONTENT_DIR_NAME = '内容'
export const LIBRARY_README_NAME = 'README.md'
export const LIBRARY_INDEX_NAME = '思维导图.json'
export const LIBRARY_BOOK_NAME = '世界书.json'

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
 * 算出工作区的全部路径。**只算，不建**——建目录一律走 ensureGroupDirs（惰性）。
 */
export function layoutPaths({ cwd, repoDir, studioDir, linksFile } = {}) {
  if (!cwd) throw new Error('layoutPaths 需要 cwd')
  const root = path.resolve(cwd)
  const repo = resolveRepoDir(root, repoDir)
  const studio = resolveStudioDir(root, studioDir)
  const workbench = path.join(studio, WORKBENCH_DIR_NAME)
  const logs = path.join(workbench, LOG_DIR_NAME)
  const docs = path.join(workbench, DOCS_DIR_NAME)
  const tempDocs = path.join(workbench, TEMP_DOCS_DIR_NAME)
  const results = path.join(studio, RESULTS_DIR_NAME)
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
    reject: path.join(tempDocs, REJECT_DIR_NAME),
    truncate: path.join(tempDocs, TRUNCATE_DIR_NAME),
    trash: path.join(tempDocs, TRASH_DIR_NAME),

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
    paths.reject,
    paths.truncate,
    paths.logs,
    paths.conflicts,
    paths.ledgerExports,
    paths.results,
    paths.exportFiles,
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
