// 测试支撑：在临时目录里搭一个真工作区（真 fs、真 sqlite），不碰用户数据。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')
const load = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href)

export async function makeWorkspace({ docs = [], features = null, bind = '00', name = 'ws', twoPhase = 'warn', layout = 'legacy' } = {}) {
  const { layoutPaths, ensureWorkspaceLayout } = await load('src/workspace-layout.mjs')
  const { createContext } = await load('src/core/context.mjs')
  const { withSubject } = await load('src/core/context.mjs')

  const base = fs.mkdtempSync(path.join(os.tmpdir(), `wb-${name}-`))
  const cwd = path.join(base, '会话工作区')
  const dataDir = path.join(base, '插件数据')
  fs.mkdirSync(cwd, { recursive: true })
  fs.mkdirSync(dataDir, { recursive: true })
  ensureWorkspaceLayout({ cwd })

  const paths = layoutPaths({ cwd })
  for (const doc of docs) {
    const relative = typeof doc === 'string' ? doc : doc.file
    const text = typeof doc === 'string' ? '' : doc.text
    const abs = path.join(paths.docs, relative)
    fs.mkdirSync(path.dirname(abs), { recursive: true })
    fs.writeFileSync(abs, text, 'utf8')
  }
  if (features) {
    fs.mkdirSync(path.dirname(paths.features), { recursive: true })
    fs.writeFileSync(paths.features, JSON.stringify(features, null, 2), 'utf8')
  }

  const sessionId = `session-${name}`
  const subject = withSubject({ sessionId, dataDir })
  if (bind) subject.bind(bind)
  const config = { repoDir: '大肥鱼仓库', studioDir: '大肥鱼工作室', dataDir, twoPhase, layout }
  const context = createContext({ cwd, config, subject, mode: 'rw' })
  const { closeAllStores } = await load('src/store/index.mjs')
  const cleanup = () => {
    // Windows 上库文件被打开时删不掉：先关连接（并做 WAL checkpoint）
    try {
      closeAllStores()
    } catch {
      /* 已关闭 */
    }
    try {
      fs.rmSync(base, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
    } catch {
      /**
       * 清理失败**不该让套件变红**（2026-12-03）：发布物（dist）里有一份**独立的**连接缓存，
       * 源码侧 closeAllStores 关不掉它，Windows 会锁住 .db。这里退化成"留一个临时目录"，
       * 由系统临时目录清理；断言结果不受影响。
       */
    }
  }
  return { base, cwd, dataDir, sessionId, subject, config, context, paths, cleanup }
}

/** 造一篇合法条目文档。 */
export function docText({ title, summary = '一句话简介。', detail = '一段详情。', sources = ['大肥鱼仓库/投递/稿子.txt'], ai = null, children = [], ts = null }) {
  const lines = [`# ${title}`, `简介：${summary}`, `详情：${detail}`, '用户原文：']
  for (const source of sources) lines.push(`${source}${ts ? ` @ts=${ts}` : ''}`)
  for (const source of sources) lines.push(`> 来自 ${source} 的原文。`)
  if (ai) lines.push('AI 补充：', `整理：${ai}`)
  for (const child of children) {
    lines.push(`## ${child.title}`, `简介：${child.summary ?? '子条目简介。'}`, `详情：${child.detail ?? '子条目详情。'}`, '用户原文：')
    for (const source of child.sources ?? sources) lines.push(source)
  }
  return lines.join('\n') + '\n'
}

export function fileName(categoryName, name, subPath = []) {
  const SEP = '\uFF5C'
  return [categoryName, ...subPath, name].join(SEP) + '.txt'
}

export async function core() {
  return {
    layout: await load('src/workspace-layout.mjs'),
    identity: await load('src/core/identity.mjs'),
    write: await load('src/core/write.mjs'),
    read: await load('src/core/read.mjs'),
    resolve: await load('src/core/resolve.mjs'),
    reconcile: await load('src/core/reconcile.mjs'),
    context: await load('src/core/context.mjs'),
    dao: await load('src/store/dao.mjs'),
    open: await load('src/store/index.mjs'),
    reset: await load('src/store/reset.mjs'),
    ledger: await load('src/store/index.mjs'),
    envelope: await load('src/core/envelope.mjs'),
  }
}
