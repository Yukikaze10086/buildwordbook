// 工作区上下文：把「会话 → 工作区 → 组 → 路径 → 库」这条链一次算清。
// 设计说明、历史取舍与踩过的坑见 docs/代码解析.md#src-core-context

import fs from 'node:fs'
import path from 'node:path'
import { layoutPaths } from '../workspace-layout.mjs'
import { layoutBase, groupDirsV2 } from '../workspace-layout-v2.mjs'
import { emptyRegistry, ensureRegistry, registryFileOf, registryGet } from './groups-registry.mjs'
import { openStoreCached } from '../store/index.mjs'
import { resolveGroup, groupDirsOf, DEFAULT_GROUP } from './groups.mjs'
import { readFeatures } from './features.mjs'
import { wbError, CODES } from './envelope.mjs'
import { assertDataDirSafe } from './control-plane.mjs'

/** 宿主可信的会话信息。工具侧来自 `exec.agent.session.header`（2.0 实测过）。 */
function sessionInfoOf(exec) {
  const header = exec?.agent?.session?.header ?? exec?.session?.header ?? null
  const id = header?.id ?? header?.sessionId ?? exec?.agent?.session?.id ?? null
  const cwd = header?.cwd ?? exec?.agent?.session?.cwd ?? null
  return { id: id ? String(id) : null, cwd: cwd ? String(cwd) : null }
}

/**
 * 布局 v2 判定：
 *   · `config.layout === 'v2'` 强制；
 *   · `legacy`/`v1` 强制旧布局；
 *   · auto：有 `大肥鱼工作室/.wb/layout.json` 就是 v2，否则旧布局（存量工作区不迁移不误读）。
 */
function isV2Layout(cwd, config = {}) {
  if (config.layout === 'v2') return true
  if (config.layout === 'legacy' || config.layout === 'v1') return false
  try {
    const studio = path.join(path.resolve(cwd), config.studioDir || '大肥鱼工作室')
    if (fs.existsSync(path.join(studio, '.wb', 'layout.json'))) return true
    // 旧布局的指纹：任一旧目录存在就按旧布局读，绝不误判成空工作区。
    for (const legacy of ['创作台', '成品库', '设定条目', '工作区']) {
      if (fs.existsSync(path.join(studio, legacy))) return false
    }
    // 空工作区：按 v2 初始化。
    return true
  } catch {
    return false
  }
}

export function layoutModeOf(cwd, config = {}) {
  return isV2Layout(cwd, config) ? 'v2' : 'legacy'
}

/**
 * @param {{cwd: string, config?: object, subject?: object, group?: string, mode?: 'ro'|'rw', now?: Function}} options
 */
export function createContext({ cwd, config = {}, subject = null, group = null, mode = 'rw', now } = {}) {
  if (!cwd) {
    throw wbError(CODES.WORKSPACE_UNRESOLVED, '拿不到会话工作区目录。', { hint: '先让会话在一个工作区里打开（面板顶部可切换）。' })
  }
  if (isV2Layout(cwd, config)) {
    return createContextV2({ cwd, config, subject, group, mode, now })
  }
  return createContextV1({ cwd, config, subject, group, mode, now })
}

/** 布局 v2：组优先、每组件一个库。 */
function createContextV2({ cwd, config = {}, subject = null, group = null, mode = 'rw', now } = {}) {
  const base = layoutBase({ cwd, repoDir: config.repoDir, studioDir: config.studioDir })
  const registry =
    mode === 'ro' && !fs.existsSync(registryFileOf(base))
      ? emptyRegistry()
      : ensureRegistry(base)

  const explicit = group === null || group === undefined || String(group).trim() === '' ? null : String(group).trim()
  const bound = subject?.boundGid ?? null
  if (explicit && bound && explicit !== bound) {
    throw wbError(CODES.GROUP_FORBIDDEN, `本会话绑定的是组 ${bound}，不能访问组 ${explicit}。`, {
      hint: '换绑（面板「切换组」）或让另一个会话去处理那个组。',
      data: { bound, target: explicit },
    })
  }
  const gid = explicit ?? bound ?? '00'
  const row = registryGet(registry, gid)
  if (!row) {
    throw wbError(CODES.GROUP_REQUIRED, `组 ${gid} 不在注册表里。`, {
      hint: '在面板里选一个组（或建一个）；绑定是每个会话一次的动作。',
      data: { options: Object.values(registry.groups) },
    })
  }
  if (row.archivedAt) {
    throw wbError(CODES.GROUP_FORBIDDEN, `组 ${gid} 已归档，不能再读写。`, {
      hint: '换绑到一个没归档的组。',
      data: { gid },
    })
  }

  const dirs = groupDirsV2(base, row)
  const storeExists = fs.existsSync(dirs.store)
  const db = storeExists || mode === 'rw' ? openStoreCached({ file: dirs.store, now }) : null
  if (db) {
    try {
      db.prepare('UPDATE groups SET dir = ?, name = ? WHERE gid = ?').run(row.dir, row.name, row.gid)
    } catch {
      /* 老库没有 groups 表时由 ensureSchema 负责 */
    }
  }

  const { features, exists: featuresExists, broken: featuresBroken } = readFeatures(base.features)
  const paths = {
    ...base,
    ...dirs,
    // 兼容旧字段名
    repoInbox: dirs.inbox,
    linksDir: dirs.links,
    workbench: dirs.studioRoot,
    exportFiles: path.join(dirs.results, '导出文件'),
    aiLibrary: path.join(dirs.results, '导出文件', 'AI文库'),
    resultsBookHtml: path.join(dirs.results, '世界书.html'),
    resultsBookJson: path.join(dirs.results, '世界书.json'),
    resultsMindmapHtml: path.join(dirs.results, '世界书思维导图.html'),
    resultsMindmapMd: path.join(dirs.results, '世界书思维导图.md'),
    resultsMindmapJson: path.join(dirs.results, '世界书思维导图.json'),
    resultsGraphHtml: path.join(dirs.results, '知识图谱.html'),
    resultsEvolutionMd: path.join(dirs.results, '演变时间线.md'),
    usage: path.join(base.cwd, '使用说明.md'),
    features: base.features,
    codebook: base.codebook,
    layout: 'v2',
  }

  const context = {
    cwd: base.cwd,
    config,
    paths,
    dirs,
    group: { gid: row.gid, name: row.name, dir: row.dir, row, autoBound: false },
    groupId: row.gid,
    sessionId: subject?.sessionId ?? null,
    db,
    storeExists,
    features,
    featuresExists,
    featuresBroken,
    mode,
    now,
    layout: 'v2',
    groupWarnings() {
      const warnings = []
      if (featuresBroken) warnings.push({ code: 'FEATURES_BROKEN', message: 'features.json 解析失败，已按默认开关运行。' })
      return warnings
    },
  }
  return context
}

/** 旧布局（单库 + 根/子目录特判）。保留到迁移完成。 */
function createContextV1({ cwd, config = {}, subject = null, group = null, mode = 'rw', now } = {}) {
  const paths = layoutPaths({ cwd, repoDir: config.repoDir, studioDir: config.studioDir })
  const storeExists = fs.existsSync(paths.store)
  const db = storeExists || mode === 'rw' ? openStoreCached({ file: paths.store, now }) : null

  let resolvedGroup = null
  if (db && subject) resolvedGroup = resolveGroup({ subject, db, group, autoBindDefault: true })
  else if (subject) {
    const gid = subject.boundGid ?? DEFAULT_GROUP
    resolvedGroup = { gid, name: gid === DEFAULT_GROUP ? '未分组' : gid, dir: gid === DEFAULT_GROUP ? '' : gid, row: null, autoBound: false }
  } else {
    resolvedGroup = { gid: DEFAULT_GROUP, name: '未分组', dir: '', row: null, autoBound: false }
  }

  const dirs = groupDirsOf(paths, resolvedGroup)
  const { features, exists: featuresExists, broken: featuresBroken } = readFeatures(paths.features)

  const context = {
    cwd: paths.cwd,
    config,
    paths,
    dirs,
    group: resolvedGroup,
    groupId: resolvedGroup.gid,
    sessionId: subject?.sessionId ?? null,
    db,
    storeExists,
    features,
    featuresExists,
    featuresBroken,
    mode,
    now,
    /** 多组环境下没有绑定：把选择权交回给人（不猜）。 */
    groupWarnings() {
      const warnings = []
      if (resolvedGroup.autoBound) {
        warnings.push({ code: 'GROUP_AUTO_BOUND', message: `本会话还没绑定组，已自动绑定默认组 ${resolvedGroup.gid}（只有一个组时才这样）。` })
      }
      if (featuresBroken) warnings.push({ code: 'FEATURES_BROKEN', message: 'features.json 解析失败，已按默认开关运行。' })
      return warnings
    },
  }
  return context
}

/** 一次工具调用的完整入口：会话 → 主体 → 上下文。 */
export function contextForExec(exec, config = {}, { mode = 'rw', group = null, now } = {}) {
  const { id, cwd } = sessionInfoOf(exec)
  const dataDir = config.dataDir
  const subject = withSubject({ sessionId: id, dataDir, cwd })
  return createContext({ cwd: cwd ?? config.cwd, config, subject, group, mode, now })
}

/** 相对工作区的展示路径（回执/水印用）。 */
export function relPath(context, file) {
  return path.relative(context.cwd, file).split(path.sep).join('/')
}

/* ────────────── 会话主体与组绑定（2026-12-03 自 core/subject.mjs 并入） ──────────────
 * 为什么并入：本文件的 contextForExec() 每一步都在用 subject（会话 → 主体 → 组），
 * 而 subject 只有 108 行、三个调用点（context / panel 的 bind / 面板通道的 list），
 * 拆着放只会让「上下文」这件事分布在两个文件里。
 * 原设计说明见 docs/代码解析.md#src-core-subject。
 */
// 主体（会话）与组绑定表。
// 设计说明、历史取舍与踩过的坑见 docs/代码解析.md#src-core-subject


const BINDINGS_FILE = 'bindings.json'

const CACHE = new Map()

function bindingsFileOf(dataDir) {
  if (!dataDir) throw wbError(CODES.INTERNAL_ERROR, '缺少插件数据目录（ctx.dataDir）')
  return path.join(dataDir, BINDINGS_FILE)
}

function loadRaw(dataDir) {
  const file = bindingsFileOf(dataDir)
  const hit = CACHE.get(file)
  if (hit) return hit
  let map = {}
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      map = Object.fromEntries(Object.entries(parsed).filter(([, v]) => typeof v === 'string' && v.trim()))
    }
  } catch {
    map = {}
  }
  CACHE.set(file, map)
  return map
}

function saveRaw(dataDir, map) {
  const file = bindingsFileOf(dataDir)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(map, null, 2) + '\n', 'utf8')
  CACHE.set(file, map)
  return map
}

export function listBindings(dataDir) {
  return { ...loadRaw(dataDir) }
}

export function bindSession(dataDir, sessionId, gid) {
  if (!sessionId) throw wbError(CODES.WORKSPACE_UNRESOLVED, '绑定需要可信的会话 id。')
  const map = { ...loadRaw(dataDir), [sessionId]: String(gid) }
  saveRaw(dataDir, map)
  return map[sessionId]
}

function unbindSession(dataDir, sessionId) {
  const map = { ...loadRaw(dataDir) }
  delete map[sessionId]
  saveRaw(dataDir, map)
  return true
}

/**
 * 一个会话的授权主体。
 *
 * 工具侧：`exec.agent.session.header.id`（宿主可信，2.0 已实测见 `index.js:991`）。
 * 面板侧：宿主可信通道给的 sessionId；拿不到 → `WORKSPACE_UNRESOLVED`（不猜）。
 */
export function withSubject({ sessionId, dataDir, cwd = null }) {
  if (!sessionId) {
    throw wbError(CODES.WORKSPACE_UNRESOLVED, '拿不到可信的会话 id，无法确定工作区与组。', {
      hint: '在面板里选一个工作区，或在会话里重试；插件不接受浏览器自报的 sessionId。',
    })
  }
  if (!dataDir) throw wbError(CODES.INTERNAL_ERROR, '缺少插件数据目录（ctx.dataDir）')
  // C7：绑定表也不能落在工作区里（agent 能改自己的组绑定）
  if (cwd) assertDataDirSafe({ dataDir, roots: [cwd], label: '会话绑定（bindings.json）' })

  const boundGid = () => loadRaw(dataDir)[sessionId] ?? null

  return {
    sessionId,
    dataDir,
    get boundGid() {
      return boundGid()
    },
    bind(gid) {
      return bindSession(dataDir, sessionId, gid)
    },
    unbind() {
      return unbindSession(dataDir, sessionId)
    },
    /** 跨组判定**优先于存在性**：命中他组一律 FORBIDDEN，不返 NOT_FOUND、不返空。 */
    assertGroup(gid, { options = [] } = {}) {
      const bound = boundGid()
      const target = gid ? String(gid) : bound
      if (!bound) {
        throw wbError(CODES.GROUP_REQUIRED, '这个会话还没绑定组。', {
          hint: '在面板顶部选一个组（或建一个），绑定是每个会话一次的动作。',
          data: { options },
        })
      }
      if (!target) return bound
      if (target !== bound) {
        throw wbError(CODES.GROUP_FORBIDDEN, `本会话绑定的是组 ${bound}，不能访问组 ${target}。`, {
          hint: '换绑（面板「切换组」）或让另一个会话去处理那个组。',
          data: { bound, target },
        })
      }
      return bound
    },
  }
}
