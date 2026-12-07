// 工作区布局 v2：组优先（输入 + 产出同构）。
//
// 规则（2026-12-07 用户定稿）：
//   大肥鱼仓库/<组>/{投递,分享链接}
//   大肥鱼工作室/<组>/{设定,设定.db,成品,工作区/{草稿,回收站,任务书.md,...}}
//   默认组也建文件夹：dir = 未分组
//
// 本模块只做"算路径 + 幂等建目录"，不碰库、不碰业务。
// 与 v1（workspace-layout.mjs）并存，供 context/迁移逐批切换；不要在半态时同时读写两套。

import fs from 'node:fs'
import path from 'node:path'

export const LAYOUT_V2 = 'book-v2'
export const DEFAULT_GROUP_DIR = '未分组'

export const GROUP_SUBDIRS = Object.freeze({
  inbox: '投递',
  links: '分享链接',
  settings: '设定',
  results: '成品',
  work: '工作区',
  drafts: '草稿',
  trash: '回收站',
  task: '任务书.md',
})

/** 组目录名不能与固定子目录/全局目录撞名，否则默认组与新组会覆盖同一路径。 */
export const RESERVED_GROUP_DIRS = Object.freeze([
  DEFAULT_GROUP_DIR,
  GROUP_SUBDIRS.inbox,
  GROUP_SUBDIRS.links,
  GROUP_SUBDIRS.settings,
  GROUP_SUBDIRS.results,
  GROUP_SUBDIRS.work,
  '.wb',
])

export function isReservedGroupDir(dir) {
  const name = String(dir ?? '').trim()
  return !name || RESERVED_GROUP_DIRS.includes(name)
}

export function assertGroupDir(dir, { allowDefault = false } = {}) {
  const name = String(dir ?? '').trim()
  if (!name) throw new Error('v2 要求每个组都有目录名（默认组是「未分组」）')
  if (!(allowDefault && name === DEFAULT_GROUP_DIR) && RESERVED_GROUP_DIRS.includes(name)) {
    throw new Error(`组目录名是保留字：${name}`)
  }
  if (/[\\/:*?"<>|]/.test(name) || name === '.' || name === '..' || /[. ]$/.test(name)) {
    throw new Error(`组目录名不合法：${name}`)
  }
  return name
}

/**
 * @param {{repo: string, studio: string}} base layoutPaths() 的全局根
 * @param {{gid: string, dir: string}} group
 */
export function groupDirsV2(base, group) {
  const dir = assertGroupDir(group?.dir, { allowDefault: true })
  const repoRoot = path.join(base.repo, dir)
  const studioRoot = path.join(base.studio, dir)
  const work = path.join(studioRoot, GROUP_SUBDIRS.work)

  return {
    gid: group?.gid ?? '00',
    dir,
    repoRoot,
    studioRoot,

    // 输入
    inbox: path.join(repoRoot, GROUP_SUBDIRS.inbox),
    links: path.join(repoRoot, GROUP_SUBDIRS.links),
    linksFile: path.join(repoRoot, GROUP_SUBDIRS.links, '链接清单.txt'),

    // 产出
    docs: path.join(studioRoot, GROUP_SUBDIRS.settings),
    store: path.join(studioRoot, '设定.db'),
    results: path.join(studioRoot, GROUP_SUBDIRS.results),

    // 工作区
    work,
    logs: work,
    tempDocs: path.join(work, GROUP_SUBDIRS.drafts),
    split: path.join(work, GROUP_SUBDIRS.drafts, '拆解'),
    reject: path.join(work, GROUP_SUBDIRS.drafts, '_拒收'),
    truncate: path.join(work, GROUP_SUBDIRS.drafts, '截断抢救'),
    trash: path.join(work, GROUP_SUBDIRS.trash),
    task: path.join(work, GROUP_SUBDIRS.task),
    conflicts: path.join(work, '冲突'),
    ledgerExports: path.join(work, '台账导出'),
  }
}

const LINKS_TEMPLATE = [
  '# 世界书助手 · 网页链接',
  '# 一行一个链接；以 # 开头的行会被忽略。',
  '# 示例（把 xxxxxxxx 换成你自己的分享 id，再删掉这一行前面的 # ）：',
  '# https://chat.deepseek.com/share/xxxxxxxxxxxxxxxx',
  '',
].join('\n')

/** 工作区全局根（不含任何组）。供 context / 注册表使用。 */
export function layoutBase({ cwd, repoDir = '大肥鱼仓库', studioDir = '大肥鱼工作室' } = {}) {
  if (!cwd) throw new Error('layoutBase 需要 cwd')
  const root = path.resolve(cwd)
  const repo = path.isAbsolute(repoDir) ? repoDir : path.join(root, repoDir)
  const studio = path.isAbsolute(studioDir) ? studioDir : path.join(root, studioDir)
  const wb = path.join(studio, '.wb')
  return {
    cwd: root,
    repo,
    studio,
    wb,
    features: path.join(wb, 'features.json'),
    codebook: path.join(wb, 'codebook.json'),
    layoutFile: path.join(wb, 'layout.json'),
    globalLogs: path.join(wb, 'logs'),
  }
}

function mkdirp(dir) {
  if (fs.existsSync(dir)) return false
  fs.mkdirSync(dir, { recursive: true })
  return true
}

/** 幂等建一个组的全部目录（默认组与新组完全同一段代码，没有特判）。 */
export function ensureGroupDirsV2(base, group) {
  const dirs = groupDirsV2(base, group)
  const created = []
  for (const key of ['inbox', 'links', 'docs', 'results', 'work', 'tempDocs', 'split', 'reject', 'truncate', 'trash', 'conflicts', 'ledgerExports']) {
    if (mkdirp(dirs[key])) created.push(dirs[key])
  }
  if (!fs.existsSync(dirs.linksFile)) {
    try {
      fs.writeFileSync(dirs.linksFile, LINKS_TEMPLATE, 'utf8')
      created.push(dirs.linksFile)
    } catch {
      /* 链接清单写不进去不影响建目录 */
    }
  }
  return { ...dirs, created }
}

/**
 * 新工作区：建全局区 + 默认组「未分组」。**不建任何命名组**（惰性）。
 * @param {{cwd:string, repoDir?:string, studioDir?:string, now?:Function}} options
 */
export function ensureWorkspaceV2({ cwd, repoDir = '大肥鱼仓库', studioDir = '大肥鱼工作室', now = () => new Date().toISOString() } = {}) {
  if (!cwd) throw new Error('ensureWorkspaceV2 需要 cwd')
  const root = path.resolve(cwd)
  const repo = path.isAbsolute(repoDir) ? repoDir : path.join(root, repoDir)
  const studio = path.isAbsolute(studioDir) ? studioDir : path.join(root, studioDir)
  const wb = path.join(studio, '.wb')
  const created = []
  for (const dir of [repo, studio, wb, path.join(wb, 'logs')]) if (mkdirp(dir)) created.push(dir)
  const group = ensureGroupDirsV2({ repo, studio }, { gid: '00', dir: DEFAULT_GROUP_DIR })
  created.push(...group.created)
  const layoutFile = path.join(wb, 'layout.json')
  if (!fs.existsSync(layoutFile)) {
    fs.writeFileSync(layoutFile, JSON.stringify({ layout: LAYOUT_V2, createdAt: now() }, null, 2) + '\n', 'utf8')
    created.push(layoutFile)
  }
  const groupsFile = path.join(wb, 'groups.json')
  if (!fs.existsSync(groupsFile)) {
    const registry = {
      version: 1,
      groups: { '00': { gid: '00', name: DEFAULT_GROUP_DIR, dir: DEFAULT_GROUP_DIR, order: 0, archivedAt: null } },
    }
    fs.writeFileSync(groupsFile, JSON.stringify(registry, null, 2) + '\n', 'utf8')
    created.push(groupsFile)
  }
  return { ok: true, repo, studio, wb, group, created }
}
