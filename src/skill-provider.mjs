// 把 bundle 自带的 `skills/` 目录注册成技能 provider。
// 设计说明、历史取舍与踩过的坑见 docs/代码解析.md#src-skill-provider
// 可改：内部实现（重构 / 性能 / 注释）—— 改完跑 node scripts/check-syntax.mjs && node test/run.mjs。
// 不可改：工具名与参数、错误码、工作区目录名、台账与库结构字段；这些是对外契约（见 docs/守卫总表.md）。

import fs from 'node:fs'
import path from 'node:path'

const BUNDLED_SKILL_RANK = 600

const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

function toBool(raw, fallback = true) {
  if (raw === undefined || raw === null || raw === '') return fallback
  const s = String(raw).trim().toLowerCase()
  if (s === 'false' || s === 'no' || s === '0' || s === 'off') return false
  if (s === 'true' || s === 'yes' || s === '1' || s === 'on') return true
  return fallback
}

function parseInvocation(meta = {}) {
  return {
    modelInvocable: !toBool(meta['disable-model-invocation'], false),
    userInvocable: toBool(meta['user-invocable'], true),
  }
}

function parseFrontmatter(text) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text)
  if (!match) return { meta: {}, body: text.trim() }

  const meta = {}
  let currentKey = null
  for (const line of match[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line)
    if (kv) {
      currentKey = kv[1]
      const raw = kv[2].trim()
      meta[currentKey] = /^[>|][-+]?$/.test(raw) ? '' : raw
      continue
    }

    if (currentKey !== null && /^\s+\S/.test(line)) {
      meta[currentKey] = `${meta[currentKey]} ${line.trim()}`.trim()
    }
  }
  for (const key of Object.keys(meta)) {
    meta[key] = meta[key].replace(/^(['"])([\s\S]*)\1$/, '$2').trim()
  }
  return { meta, body: match[2].trim() }
}

function discoverBundledSkills(skillRoot, providerName) {
  if (!fs.existsSync(skillRoot)) return []
  const candidates = []
  for (const entry of fs.readdirSync(skillRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const dir = path.join(skillRoot, entry.name)
    const file = path.join(dir, 'SKILL.md')
    if (!fs.existsSync(file)) continue
    const { meta } = parseFrontmatter(fs.readFileSync(file, 'utf8'))
    const name = meta.name ?? entry.name
    if (!SKILL_NAME.test(name)) continue
    if (!meta.description) continue
    candidates.push({
      name,
      description: meta.description,
      ...(meta.whenToUse ? { whenToUse: meta.whenToUse } : {}),

      invocation: parseInvocation(meta),
      source: 'bundled',
      rank: BUNDLED_SKILL_RANK,
      provider: providerName,
      path: file,
      locator: { path: file, directory: dir },
    })
  }
  return candidates
}

export function makeBundledSkillProvider({ skillRoot, providerName = 'worldbook-bundle' }) {
  return {
    name: providerName,
    list() {
      return Promise.resolve({ candidates: discoverBundledSkills(skillRoot, providerName), complete: true })
    },
    get(candidate) {
      const file = candidate?.locator?.path ?? candidate?.path
      const directory = candidate?.locator?.directory ?? (file ? path.dirname(file) : undefined)
      if (!file || !fs.existsSync(file)) return Promise.resolve(undefined)
      const { meta, body } = parseFrontmatter(fs.readFileSync(file, 'utf8'))
      const name = meta.name ?? candidate.name
      if (!SKILL_NAME.test(name) || !meta.description) return Promise.resolve(undefined)
      return Promise.resolve({
        name,
        description: meta.description,
        ...(meta.whenToUse ? { whenToUse: meta.whenToUse } : {}),
        invocation: parseInvocation(meta),
        source: candidate.source ?? 'bundled',
        provider: providerName,
        path: file,
        resourceBase: { kind: 'directory', path: directory },
        content: body,
      })
    },
  }
}
