// dsh-worldbook 2.1.0 —— Host 半边：只做**注册与转发**（施工 §4：≤300 行）。
// 设计说明、历史取舍与踩过的坑见 docs/代码解析.md#index.js
// 可改：内部实现（重构 / 性能 / 注释）—— 改完跑 node scripts/check-syntax.mjs && node test/run.mjs。
// 不可改：工具名与参数、错误码、工作区目录名、台账与库结构字段；这些是对外契约（见 docs/守卫总表.md）。

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { contextForExec } from './src/core/context.mjs'
import { assertFeature } from './src/core/features.mjs'
import { ok, toReceipt, warn } from './src/core/envelope.mjs'
import { unlockStatus } from './src/core/unlock.mjs'
import { handlePanelRequest } from './src/server/index.mjs'
import { setSettingsStore } from './src/panel-settings.mjs'
import { makeBundledSkillProvider } from './src/skill-provider.mjs'
import { TOOL_CATALOG, catalogByCategory } from './src/tool-catalog.mjs'
import { invokeTool } from './src/tools/impl.mjs'
import {
  PERMISSIVE,
  describeRawBody,
  describeRequestKeys,
  logLine,
  normalizeConfig,
  optionalService,
  summarizePanelBodyForLog,
  textOf,
} from './src/server/plugin-support.mjs'

export const name = 'worldbook'
export const inject = ['tools']

const HERE = path.dirname(fileURLToPath(import.meta.url))
const SKILL_ROOT = path.join(HERE, 'skills')

const DEFAULT_CONFIG = { repoDir: '大肥鱼仓库', studioDir: '大肥鱼工作室', title: '世界观设定书', twoPhase: 'enforce', layout: 'auto' }

async function readPanelBody(request) {
  /** 只认"普通对象"（排掉流 / Buffer / Blob / Request / URLSearchParams 这些"看着像对象"的东西）。 */
  const isPlainObject = (value) => {
    if (!value || typeof value !== 'object') return false
    if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return false
    if (typeof value.getReader === 'function') return false
    if (typeof value.arrayBuffer === 'function' && typeof value.text === 'function') return false
    if (typeof value.append === 'function' && typeof value.getAll === 'function') return false
    const name = value.constructor && value.constructor.name
    return !name || name === 'Object'
  }

  /** JSON 文本或 query 文本 → 对象。 */
  const parseText = (value) => {
    if (typeof value !== 'string') return null
    const text = value.trim()
    if (!text) return null
    try {
      const parsed = JSON.parse(text)
      if (parsed && typeof parsed === 'object') return parsed
    } catch {
      /* 不是 JSON，再试 query 形式 */
    }
    try {
      const params = new URLSearchParams(text)
      const obj = {}
      for (const [key, item] of params) obj[key] = item
      if (Object.keys(obj).length > 0) return obj
    } catch {
      /* 两种都不是 */
    }
    return null
  }

  const toText = (value) => {
    if (typeof value === 'string') return value
    if (ArrayBuffer.isView(value)) return Buffer.from(value).toString('utf8')
    if (value instanceof ArrayBuffer) return Buffer.from(new Uint8Array(value)).toString('utf8')
    return null
  }

  // ① 现成对象（真宿主在别的路径上可能直接给对象）
  if (isPlainObject(request?.body)) return request.body
  for (const key of ['payload', 'data', 'json', 'params']) {
    if (isPlainObject(request?.[key]) && Object.keys(request[key]).length > 0) return request[key]
  }
  // ② 文本 / 字节
  const text = toText(request?.body)
  if (text !== null) {
    const parsed = parseText(text)
    if (parsed) return parsed
  }
  // ③ Web Request 自己会解析：`.json()` 最省事（content-type 由宿主保证）
  if (typeof request?.json === 'function') {
    try {
      const parsed = await request.json()
      if (parsed && typeof parsed === 'object') return parsed
    } catch {
      /* 被读过 / 不是 JSON：继续往下试 */
    }
  }
  if (typeof request?.text === 'function') {
    try {
      const parsed = parseText(await request.text())
      if (parsed) return parsed
    } catch {
      /* 同上 */
    }
  }
  // ④ 兜底：自己把流读完（8MB 上限）
  const stream = request?.body
  const readStream = async () => {
    const chunks = []
    let total = 0
    if (stream && typeof stream.getReader === 'function') {
      const reader = stream.getReader()
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        const piece = Buffer.from(value)
        chunks.push(piece)
        total += piece.length
        if (total > 8 * 1024 * 1024) break
      }
    } else if (stream && typeof stream[Symbol.asyncIterator] === 'function') {
      for await (const chunk of stream) {
        const piece = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
        chunks.push(piece)
        total += piece.length
        if (total > 8 * 1024 * 1024) break
      }
    } else {
      return null
    }
    return Buffer.concat(chunks).toString('utf8')
  }
  try {
    const raw = await readStream()
    if (raw) {
      const parsed = parseText(raw)
      if (parsed) return parsed
    }
  } catch {
    /* 流已锁/已消费：只能放弃 */
  }
  return {}
}
function defineTool({ tool, description, parameters, feature = null, handler, render = null, category = null }) {
  return {
    name: tool,
    description,
    parameters,
    category,
    output: { schema: PERMISSIVE, render: (_args, value) => [{ type: 'text', text: render ? render(value) : textOf(value) }] },
    async execute(args = {}, exec) {
      const action = tool
      let context = null
      try {
        context = contextForExec(exec, currentConfig(), { mode: 'rw' })
        if (feature) assertFeature(context.paths.features, feature)
        const data = await handler(context, args ?? {}, exec)
        const extra = Array.isArray(data?.warnings) ? data.warnings.filter((w) => w && typeof w === 'object' && w.code) : []
        return ok(action, data, { warnings: [...context.groupWarnings(), ...(context.proxyWarnings ?? []), ...extra] })
      } catch (error) {
        const receipt = toReceipt(action, error)
        const proxy = context?.proxyWarnings ?? []
        if (proxy.length > 0) receipt.warnings = [...(receipt.warnings ?? []), ...proxy]
        if (context) {
          const unlock = unlockStatus(context)
          if (unlock.unlocked || unlock.failures > 0) {
            receipt.data = { ...(receipt.data ?? {}), unlock }
          }
          if (unlock.unlocked) {
            receipt.hint = [
              receipt.hint,
              `已发钥匙 ${unlock.key}（到 ${unlock.expiresAt} 有效）：现在可以传 args.key 解锁原始读取，去核对是查询幻觉还是记录错误。`,
            ]
              .filter(Boolean)
              .join(' ')
          } else if (unlock.failures > 0) {
            receipt.warnings = [
              ...(receipt.warnings ?? []),
              warn('UNLOCK_PENDING', `传参查询已连续失败 ${unlock.failures} 次；再失败 ${unlock.needed} 次会发钥匙，届时可解锁原始读取。`),
            ]
          }
        }
        return receipt
      }
    },
  }
}

let CONFIG = { ...DEFAULT_CONFIG }
function currentConfig() {
  return CONFIG
}

function buildDefinitions() {
  return TOOL_CATALOG.map((entry) => ({
    tool: entry.tool,
    description: entry.desc,
    parameters: entry.schema,
    feature: entry.feature,
    category: entry.category,
    handler: (context, args, exec) => invokeTool(context, entry.tool, args, exec),
  }))
}

export function apply(ctx, config) {
  CONFIG = normalizeConfig(ctx, config, { defaults: DEFAULT_CONFIG, packageDir: HERE })

  CONFIG.log = (level, message) => logLine(ctx, level, message)

  setSettingsStore(path.join(CONFIG.dataDir, 'panel-settings.json'))

  const definitions = buildDefinitions().map((spec) => defineTool(spec))
  for (const definition of definitions) ctx.tools.register(definition)

  const registerSkills = (skillCtx) => {
    try {
      const skills = optionalService(skillCtx, 'skills')
      if (!skills || typeof skills.registerProvider !== 'function') return
      skills.registerProvider(() => makeBundledSkillProvider({ skillRoot: SKILL_ROOT, providerName: 'worldbook-bundle' }))
    } catch (error) {
      logLine(ctx, 'warn', `[worldbook] 技能 provider 注册失败：${error.message}`)
    }
  }
  if (typeof ctx.inject === 'function') ctx.inject(['skills'], registerSkills)

  let sessions = null
  if (typeof ctx.inject === 'function') {
    ctx.inject(['sessions'], (scope) => {
      sessions = optionalService(scope, 'sessions')
    })
  }

  if (typeof ctx.inject === 'function') {
    ctx.inject(['connection'], (scope) => {
      CONFIG.panelRoute = {
        path: '/api/worldbook',
        registered: false,
        error: null,
        service: null,
        entry: typeof __FACTORIES === 'undefined' ? 'source' : 'bundle',
      }
      try {
        CONFIG.panelRoute.service = typeof scope?.connection?.fetch?.register === 'function' ? 'connection.fetch' : 'missing'
        scope.connection.fetch.register({
          path: '/api/worldbook',
          methods: ['GET', 'POST'],
          requestBody: 'buffered',
          fetch: async (request) => {
            const method = String(request?.method ?? 'GET').toUpperCase()
            const body = await readPanelBody(request)
            try {
              const file = path.join(CONFIG.dataDir, 'panel-requests.log')
              fs.mkdirSync(CONFIG.dataDir, { recursive: true })
              const shown = summarizePanelBodyForLog(body)
              const parsedKeys = body && typeof body === 'object' && !Array.isArray(body) ? Object.keys(body).join(',') || '（空）' : '（非对象）'
              fs.appendFileSync(
                file,
                `${new Date().toISOString()} ${method} body=${describeRawBody(request)} keys=${describeRequestKeys(request)} parsedKeys=${parsedKeys} parsed=${JSON.stringify(shown).slice(0, 2000)}\n`,
                'utf8',
              )
              if (fs.statSync(file).size > 400_000) fs.writeFileSync(file, '', 'utf8')
            } catch {
              /* 日志写不进去不影响面板 */
            }
            const result = await handlePanelRequest({ method, body, request, config: CONFIG, sessions })
            if (typeof Response === 'function') {
              return new Response(JSON.stringify(result.body), {
                status: result.status,
                headers: { 'content-type': 'application/json; charset=utf-8' },
              })
            }
            return result
          },
        })
        CONFIG.panelRoute.registered = true
      } catch (error) {
        CONFIG.panelRoute.error = error?.message ?? String(error)
        logLine(ctx, 'warn', `[worldbook] 面板路由注册失败：${error.message}`)
      }

      try {
        fs.mkdirSync(CONFIG.dataDir, { recursive: true })
        const route = CONFIG.panelRoute
        fs.appendFileSync(
          path.join(CONFIG.dataDir, 'panel-boot.log'),
          `${new Date().toISOString()} entry=${route.entry} registered=${route.registered} service=${route.service} error=${route.error ?? '-'} dataDir=${CONFIG.dataDir}\n`,
          'utf8',
        )
      } catch {
        /* 启动标记写不进去不影响启动 */
      }
    })
  }

  const byCategory = catalogByCategory()
  logLine(
    ctx,
    'info',
    `[worldbook] 已注册 ${TOOL_CATALOG.length} 个工具（${byCategory.length} 类：${byCategory.map((group) => `${group.label} ${group.tools.length}`).join(' / ')}）+ 面板通道；组绑定在 ${CONFIG.dataDir}`,
  )
}

export { DEFAULT_CONFIG }
