// 功能开关（施工 §7）：`工作区/工作日志/features.json`，启动读一次。
//
// 默认：read/search/write/delete/append/export 开（基础功能）；mindmap/graph/evolution/validate 关（高级功能）。
// 关着调用 → FEATURE_DISABLED + hint 指"先开哪个"。
// 写入者（A-24）：面板的开关动作与 `features.json` 手改都生效——这里**每次读盘**，
// 不做长缓存，代价是每个工具入口读一个几百字节的文件。
import fs from 'node:fs'
import path from 'node:path'
import { wbError, CODES } from './envelope.mjs'

export const DEFAULT_FEATURES = Object.freeze({
  // 基础功能：默认开
  read: true,
  search: true,
  write: true,
  delete: true,
  append: true,
  export: true,
  // 高级功能：默认关（用户 2026-11-25 裁决 —— 思维导图 / 知识图谱 / 设定演变 / 确定性校验）
  mindmap: false,
  graph: false,
  evolution: false,
  validate: false,
  unrestricted: false,
})

export const FEATURE_ORDER = Object.freeze(['read', 'search', 'write', 'delete', 'append', 'export', 'mindmap', 'graph', 'evolution', 'validate', 'unrestricted'])

export function readFeatures(featuresFile) {
  const features = { ...DEFAULT_FEATURES }
  if (!featuresFile) return { features, exists: false, broken: false }
  let raw
  try {
    raw = fs.readFileSync(featuresFile, 'utf8')
  } catch {
    return { features, exists: false, broken: false }
  }
  try {
    const parsed = JSON.parse(raw)
    if (parsed && typeof parsed === 'object') {
      for (const key of FEATURE_ORDER) {
        if (typeof parsed[key] === 'boolean') features[key] = parsed[key]
      }
    }
    return { features, exists: true, broken: false }
  } catch {
    return { features, exists: true, broken: true }
  }
}

/** 断言某个能力已开。`extra` 用于 graph 的"entries>0"额外条件。 */
export function assertFeature(featuresFile, name, { extraOk = true, extraHint = '' } = {}) {
  const { features } = readFeatures(featuresFile)
  if (!features[name]) {
    const on = FEATURE_ORDER.filter((k) => features[k])
    throw wbError(CODES.FEATURE_DISABLED, `能力「${name}」当前是关闭的。`, {
      hint: `把 features.json 里的 "${name}" 改成 true（或在面板里打开），当前已开：${on.join(', ')}。`,
      data: { feature: name, features },
    })
  }
  if (!extraOk) {
    throw wbError(CODES.FEATURE_DISABLED, `能力「${name}」已开但前置条件不满足。`, { hint: extraHint, data: { feature: name } })
  }
  return features
}

export function writeFeatures(featuresFile, patch) {
  const { features } = readFeatures(featuresFile)
  const next = { ...features }
  for (const [key, value] of Object.entries(patch ?? {})) {
    if (FEATURE_ORDER.includes(key) && typeof value === 'boolean') next[key] = value
  }
  fs.mkdirSync(path.dirname(featuresFile), { recursive: true })
  fs.writeFileSync(featuresFile, JSON.stringify(next, null, 2) + '\n', 'utf8')
  return next
}
