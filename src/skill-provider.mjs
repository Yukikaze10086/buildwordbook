/**
 * 把 bundle 自带的 `skills/` 目录注册成技能 provider。
 *
 * 为什么要自己写：DSH 的技能目录扫描来自 `dsh-skill-filesystem` 的默认根，
 * 装到 profile 里的 bundle 不在其中，所以自带的 SKILL.md 不会被发现。
 * 技能服务本身允许插件注册 provider（`ctx.skills.registerProvider`），
 * 这里就实现最小可用的一个——只读、静态、无监听。
 *
 * 契约来自 dsh-skill / dsh-skill-filesystem 的实现：
 *   provider = { name, list(options), get(candidate, options) }
 *   candidate = { name, description, invocation?, whenToUse?, source, rank, provider, path?, locator }
 *   definition = { name, description, invocation, source, provider, content, whenToUse?, path?, resourceBase? }
 * 其中 invocation 若给出必须是 { modelInvocable: boolean, userInvocable: boolean }。
 */
import fs from 'node:fs'
import path from 'node:path'

/** 打包提供者的标准优先级（与官方 BUNDLED_SKILL_RANK 一致） */
export const BUNDLED_SKILL_RANK = 600

/** 技能名的公开文法（与 dsh-skill 的 SKILL_NAME 一致） */
const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

/**
 * 解析 SKILL.md 的调用策略。
 *
 * **这个字段是必填的**（实测踩过坑）：`SkillSummary` / `SkillCandidate` / `SkillDefinition`
 * 三者的 `invocation` 都是必填，且**注册表只替运行时 `ctx.skills.register()` 补默认值，
 * 不替 provider 的候选项补**。少了它，宿主在构建目录时读
 * `invocation.modelInvocable` 会抛 `Cannot read properties of undefined`，
 * 表现为整个会话第一轮就 `turn/end → error`，用户看到「无法运行新任务」。
 *
 * 本地提供方的约定（与 dsh-skill-filesystem 对齐）：
 *   - frontmatter `disable-model-invocation: true` → modelInvocable = false
 *   - frontmatter `user-invocable: false`          → userInvocable = false
 *   - 省略即默认 true
 */
function toBool(raw, fallback = true) {
  if (raw === undefined || raw === null || raw === '') return fallback
  const s = String(raw).trim().toLowerCase()
  if (s === 'false' || s === 'no' || s === '0' || s === 'off') return false
  if (s === 'true' || s === 'yes' || s === '1' || s === 'on') return true
  return fallback
}

export function parseInvocation(meta = {}) {
  return {
    modelInvocable: !toBool(meta['disable-model-invocation'], false),
    userInvocable: toBool(meta['user-invocable'], true),
  }
}

/**
 * 解析 SKILL.md 的 YAML frontmatter。
 * 只支持实际会用到的子集：`key: value`、折行块（`>-` / `|`）与后续缩进续行、成对引号。
 * 不引入 YAML 依赖——这是 bundle 保持「无依赖」的一部分。
 */
export function parseFrontmatter(text) {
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
    // 缩进续行（折行块或跨行标量）
    if (currentKey !== null && /^\s+\S/.test(line)) {
      meta[currentKey] = `${meta[currentKey]} ${line.trim()}`.trim()
    }
  }
  for (const key of Object.keys(meta)) {
    meta[key] = meta[key].replace(/^(['"])([\s\S]*)\1$/, '$2').trim()
  }
  return { meta, body: match[2].trim() }
}

/** 扫描 <skillRoot>/<name>/SKILL.md，产出候选（只读一次目录） */
export function discoverBundledSkills(skillRoot, providerName) {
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
      // 必填：不能条件式省略（见 parseInvocation 的说明）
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

/**
 * 构造一个只读的 bundle 技能 provider。
 * @param {{ skillRoot: string, providerName?: string }} options
 */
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

/** provider 的校验口径（供测试复用，与 dsh-skill 的 validateCandidate/validateDefinition 对齐） */
export function describeCandidateContract() {
  return {
    namePattern: SKILL_NAME,
    requiredCandidate: ['name', 'description', 'source', 'rank', 'provider'],
    requiredDefinition: ['name', 'description', 'invocation', 'source', 'provider', 'content'],
  }
}
