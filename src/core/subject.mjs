// 主体（会话）与组绑定表。
//
// **绑定不能存在工作区里**（P0-4 / 禁止事项 17）：agent 对 `设定条目/` 有写权，
// 把 `绑定.json` 放工作区等于让它自己改绑定。所以绑定落**插件数据目录**
// （`ctx.dataDir/bindings.json`），进程内缓存为准，只有面板「显式绑定」才能写。
import fs from 'node:fs'
import path from 'node:path'
import { wbError, CODES } from './envelope.mjs'

export const BINDINGS_FILE = 'bindings.json'

const CACHE = new Map()

export function bindingsFileOf(dataDir) {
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

export function unbindSession(dataDir, sessionId) {
  const map = { ...loadRaw(dataDir) }
  delete map[sessionId]
  saveRaw(dataDir, map)
  return true
}

export function resetBindingsCache() {
  CACHE.clear()
}

/**
 * 一个会话的授权主体。
 *
 * 工具侧：`exec.agent.session.header.id`（宿主可信，2.0 已实测见 `index.js:991`）。
 * 面板侧：宿主可信通道给的 sessionId；拿不到 → `WORKSPACE_UNRESOLVED`（不猜）。
 */
export function withSubject({ sessionId, dataDir }) {
  if (!sessionId) {
    throw wbError(CODES.WORKSPACE_UNRESOLVED, '拿不到可信的会话 id，无法确定工作区与组。', {
      hint: '在面板里选一个工作区，或在会话里重试；插件不接受浏览器自报的 sessionId。',
    })
  }
  if (!dataDir) throw wbError(CODES.INTERNAL_ERROR, '缺少插件数据目录（ctx.dataDir）')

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
