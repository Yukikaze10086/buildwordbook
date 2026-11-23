// 测试支撑：用一个假 ctx 把插件真的 apply 起来，然后按宿主的方式调工具。
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')

export async function bootPlugin({ dataDir, config = {} }) {
  const mod = await import(pathToFileURL(path.join(ROOT, 'index.js')).href)
  const tools = new Map()
  const order = []
  const providers = []
  const logs = []
  const ctx = {
    dataDir,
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
    skills: {
      registerProvider(provider) {
        providers.push(provider)
      },
    },
    inject(services, callback) {
      callback(ctx)
    },
  }
  mod.apply(ctx, { ...config, dataDir })
  return {
    mod,
    tools,
    order,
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
