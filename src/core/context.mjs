// 工作区上下文：把「会话 → 工作区 → 组 → 路径 → 库」这条链一次算清。
//
// 一条重要设计：**库可以不存在**。2.1 的真相是 txt，库只是索引，
// 所以只读路径在没有库的时候照样能答（扫目录 + 解析文件名），
// 这也是迁移前/删库后仍可用的原因。
import fs from 'node:fs'
import path from 'node:path'
import { layoutPaths } from '../workspace-layout.mjs'
import { openStoreCached } from '../store/open.mjs'
import { resolveGroup, groupDirsOf, DEFAULT_GROUP } from './groups.mjs'
import { readFeatures } from './features.mjs'
import { withSubject } from './subject.mjs'
import { wbError, CODES } from './envelope.mjs'

/** 宿主可信的会话信息。工具侧来自 `exec.agent.session.header`（2.0 实测过）。 */
export function sessionInfoOf(exec) {
  const header = exec?.agent?.session?.header ?? exec?.session?.header ?? null
  const id = header?.id ?? header?.sessionId ?? exec?.agent?.session?.id ?? null
  const cwd = header?.cwd ?? exec?.agent?.session?.cwd ?? null
  return { id: id ? String(id) : null, cwd: cwd ? String(cwd) : null }
}

/**
 * @param {{cwd: string, config?: object, subject?: object, group?: string, mode?: 'ro'|'rw', now?: Function}} options
 */
export function createContext({ cwd, config = {}, subject = null, group = null, mode = 'rw', now } = {}) {
  if (!cwd) {
    throw wbError(CODES.WORKSPACE_UNRESOLVED, '拿不到会话工作区目录。', { hint: '先让会话在一个工作区里打开（面板顶部可切换）。' })
  }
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
  const subject = withSubject({ sessionId: id, dataDir })
  return createContext({ cwd: cwd ?? config.cwd, config, subject, group, mode, now })
}

/** 相对工作区的展示路径（回执/水印用）。 */
export function relPath(context, file) {
  return path.relative(context.cwd, file).split(path.sep).join('/')
}
