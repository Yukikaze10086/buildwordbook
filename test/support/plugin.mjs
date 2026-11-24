// 测试支撑：用一个**忠实于 Cordis 语义**的假 ctx 把插件 apply 起来。
//
// 关键的一条（这次实机踩到的）：Cordis 里访问没有在 `inject` 声明的服务属性会**直接抛错**，
// 诊断原文是 `cannot get property "dataDir" without inject`。所以这里的 dataDir / skills
// 故意做成“一读就抛”的 getter —— 插件若在 apply() 里裸读它们，本地测试立刻红，
// 而不是等到装进宿主后整行 fiberPhase: failed、工具技能面板一起消失。
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')

function undeclared(name) {
  return () => {
    throw new Error(`cannot get property "${name}" without inject`)
  }
}

export async function bootPlugin({ dataDir, config = {}, withSkills = true, withDataDirService = false }) {
  const mod = await import(pathToFileURL(path.join(ROOT, 'index.js')).href)
  const tools = new Map()
  const order = []
  /** 注册进来的**工厂**（宿主契约：registerProvider 收工厂） */
  const factories = []
  /** 工厂被调用后得到的 provider 对象 */
  const providers = []
  const logs = []

  const skillRegistry = {
    registerProvider(factory) {
      factories.push(factory)
      try {
        providers.push(typeof factory === 'function' ? factory() : factory)
      } catch (error) {
        logs.push(`warn provider factory threw: ${error.message}`)
      }
    },
  }

  const ctx = {
    logger: {
      info: (message) => logs.push(`info ${message}`),
      warn: (message) => logs.push(`warn ${message}`),
    },
    tools: {
      register(definition) {
        if (tools.has(definition.name)) throw new Error(`重复注册工具：${definition.name}`)
        tools.set(definition.name, definition)
        order.push(definition.name)
      },
    },
    // 未 inject 就抛错的两个服务
    get dataDir() {
      if (withDataDirService) return dataDir
      return undeclared('dataDir')()
    },
    get skills() {
      return undeclared('skills')()
    },
    inject(services, callback) {
      const scope = {}
      if (services.includes('skills') && withSkills) {
        Object.defineProperty(scope, 'skills', { value: skillRegistry, enumerable: true })
      }
      if (services.includes('dataDir') && withDataDirService) {
        Object.defineProperty(scope, 'dataDir', { value: dataDir, enumerable: true })
      }
      // Cordis 只在请求的服务**全部可用**时才回调
      const available = services.every((name) => {
        if (name === 'skills') return withSkills
        if (name === 'dataDir') return withDataDirService
        return name in scope
      })
      if (available) callback(scope)
    },
  }

  mod.apply(ctx, { ...config, dataDir })
  return {
    mod,
    tools,
    order,
    factories,
    providers,
    logs,
    exec: (cwd, sessionId) => ({ agent: { session: { header: { id: sessionId, cwd } } } }),
    async call(tool, args, { cwd, sessionId }) {
      const definition = tools.get(tool)
      if (!definition) throw new Error(`没有注册工具 ${tool}`)
      return definition.execute(args, { agent: { session: { header: { id: sessionId, cwd } } } })
    },
  }
}
