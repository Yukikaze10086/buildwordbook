// 发布期单文件打包（2026-11-27）：把 index.js + src/**.mjs 合成 dist/index.mjs。
//
// 为什么不用 esbuild：这台机器上没有；本插件零运行时依赖，只需要"静态 ESM 包装"这一种能力。
// 每个模块包成 `(exports, __require) => {...}`，模块间按插件根相对路径调用。
//
// 三条硬约束：
//   1. `import.meta.url` 在包装后仍指向**本 bundle** → 统一替换成 `__PLUGIN_URL`（指向包根 index.js 的 URL），
//      与源码 `path.dirname(fileURLToPath(import.meta.url))` 的"插件根"语义一致；
//   2. 动态 `import('../../scripts/...')` 的相对路径在大文件里会失效 → 换成基于 `__PLUGIN_URL` 的 URL 解析；
//   3. `node:` 内置与裸模块必须留在顶层真实 import，不能进包装器。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')
const ENTRY = 'index.js'
const OUT = path.join(ROOT, 'dist', 'index.mjs')

const readModule = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const relOf = (abs) => path.relative(ROOT, abs).split(path.sep).join('/')

export function buildDist({ quiet = false } = {}) {
  /* ① 模块图 */
  const modules = new Map()
  const queue = [ENTRY]
  while (queue.length) {
    const rel = queue.pop()
    if (modules.has(rel)) continue
    const text = readModule(rel)
    modules.set(rel, text)
    for (const match of text.matchAll(/from\s+'(\.[^']+)'/g)) {
      queue.push(relOf(path.resolve(path.dirname(path.join(ROOT, rel)), match[1])))
    }
    for (const match of text.matchAll(/^import\s+'(\.[^']+)'/gm)) {
      queue.push(relOf(path.resolve(path.dirname(path.join(ROOT, rel)), match[1])))
    }
  }

  /* ② 逐个包装 */
  const externals = new Map()
  const externalOf = (spec) => {
    if (!externals.has(spec)) externals.set(spec, `__ext${externals.size}`)
    return externals.get(spec)
  }
  const moduleIdOf = (fromRel, spec) => relOf(path.resolve(path.dirname(path.join(ROOT, fromRel)), spec))

  const wrapped = []
  let entryExports = []
  for (const [rel, source] of modules) {
    let body = source
    const requireLines = []
    const exportMap = new Map()

    // 静态 import
    body = body.replace(/^import\s+([\s\S]*?)\s+from\s+'([^']+)'[ \t]*;?[ \t]*$/gm, (statement, clause, spec) => {
      const target = spec.startsWith('.') ? `__require(${JSON.stringify(moduleIdOf(rel, spec))})` : externalOf(spec)
      const trimmed = clause.trim()
      const braceMatch = /^\{([\s\S]*)\}$/.exec(trimmed)
      if (braceMatch) {
        const pairs = braceMatch[1]
          .split(',')
          .map((piece) => piece.trim())
          .filter(Boolean)
          .map((piece) => {
            const [src, alias] = piece.split(/\s+as\s+/)
            return alias ? `${src.trim()}: ${alias.trim()}` : src.trim()
          })
        requireLines.push(`const { ${pairs.join(', ')} } = ${target};`)
        return ''
      }
      const nsMatch = /^\*\s+as\s+([A-Za-z_$][\w$]*)$/.exec(trimmed)
      if (nsMatch) {
        requireLines.push(`const ${nsMatch[1]} = ${target};`)
        return ''
      }
      if (!/^[A-Za-z_$][\w$]*$/.test(trimmed)) throw new Error(`${rel}: 不支持的 import 形状 → ${statement.trim()}`)
      requireLines.push(`const ${trimmed} = ${target}.default;`)
      return ''
    })

    // 裸 import（副作用）
    body = body.replace(/^import\s+'([^']+)'[ \t]*;?[ \t]*$/gm, (statement, spec) => {
      const target = spec.startsWith('.') ? `__require(${JSON.stringify(moduleIdOf(rel, spec))})` : externalOf(spec)
      requireLines.push(`${target};`)
      return ''
    })

    // export 声明
    body = body.replace(/^export\s+(async\s+)?function\s+([A-Za-z_$][\w$]*)/gm, (m, asyncKw, name) => {
      exportMap.set(name, name)
      return `${asyncKw ?? ''}function ${name}`
    })
    body = body.replace(/^export\s+(const|let|var)\s+([A-Za-z_$][\w$]*)/gm, (m, keyword, name) => {
      exportMap.set(name, name)
      return `${keyword} ${name}`
    })
    body = body.replace(/^export\s+class\s+([A-Za-z_$][\w$]*)/gm, (m, name) => {
      exportMap.set(name, name)
      return `class ${name}`
    })
    body = body.replace(/^export\s*\{([^}]*)\}[ \t]*;?[ \t]*$/gm, (m, list) => {
      for (const piece of list.split(',')) {
        const part = piece.trim()
        if (!part) continue
        const [src, alias] = part.split(/\s+as\s+/)
        exportMap.set((alias ?? src).trim(), src.trim())
      }
      return ''
    })
    if (/^export\s+\*|^export\s*\{[^}]*\}\s*from/m.test(body)) throw new Error(`${rel}: 含 re-export，打包器不支持`)
    /**
     * 终检（2026-12-04）：包装器只吃「静态 ESM」。
     *
     * 上面几条替换都是**按行模式**匹配的：只要有一行没被匹配掉（import 行尾加注释、`export default`、
     * 带注释的 import 子句、将来出现的 `export * as ns` 等），它就会原样落进包装函数体里，
     * 变成**只有装包后才暴露的 SyntaxError** —— 这个坑不会在 `npm run build` 时报，只有 r5/用户现场能看到。
     * 所以在这里直接失败：宁可构建红，不带病发布。
     */
    const leftover = /^\s*(import|export)\s[^\n]*$/m.exec(body)
    if (leftover) {
      throw new Error(
        `${rel}: 有未处理的 ${leftover[1]} 行（打包器不支持这种形状，且会产出坏包）：${leftover[0].trim().slice(0, 120)}`,
      )
    }

    // 按模块重放"原 URL"（保留目录层级），见文件头注释
    body = body.replace(/import\.meta\.url/g, `__moduleUrl(${JSON.stringify(rel)})`)
    // 动态 import 的相对路径 → 同样基于该模块的伪 URL 解析
    body = body.replace(/import\(\s*'(\.[^']+)'\s*\)/g, (m, spec) => {
      const fromRoot = moduleIdOf(rel, spec)
      return `import(__moduleUrl(${JSON.stringify(fromRoot)}))`
    })

    const exportsCode = [...exportMap.entries()].map(([exported, local]) => `    ${JSON.stringify(exported)}: ${local},`).join('\n')
    const code = `${requireLines.join('\n')}\n${body.trim()}\n  __ex({\n${exportsCode}\n  })`
    if (rel === ENTRY) entryExports = [...exportMap.keys()]
    wrapped.push({ rel, code })
  }

  /* ③ 组装 */
  const prelude = [
    '// ─────────────────────────────────────────────────────────────',
    '// dsh-worldbook 发布产物（由 scripts/build-dist.mjs 生成，勿手改）',
    '// 源码：index.js + src/**.mjs —— 这里压成一个文件，宿主只解析一次模块图。',
    '// ─────────────────────────────────────────────────────────────',
    "import path from 'node:path'",
    "import { fileURLToPath, pathToFileURL } from 'node:url'",
    ...[...externals.entries()].map(([spec, alias]) => `import * as ${alias} from ${JSON.stringify(spec)}`),
    '',
    '// 包根 = 本文件上一级（dist/index.mjs → 包根）',
    'const __BUNDLE_DIR = path.dirname(fileURLToPath(import.meta.url))',
    '/** 把一个"包内相对路径"还原成它**在源码树里本来该在**的 URL（保留层级，dirname×N 才不跑偏） */',
    'const __moduleUrl = (rel) => pathToFileURL(path.join(__BUNDLE_DIR, "..", rel)).href',
    'const __PLUGIN_URL = __moduleUrl("index.js")',
    'const __FACTORIES = new Map()',
    'const __CACHE = new Map()',
    'function __require(id) {',
    '  if (__CACHE.has(id)) return __CACHE.get(id)',
    '  const factory = __FACTORIES.get(id)',
    '  if (!factory) throw new Error(`bundle: 未知模块 ${id}`)',
    '  const exports = {}',
    '  __CACHE.set(id, exports)',
    '  factory(exports, __require)',
    '  return exports',
    '}',
    '',
  ].join('\n')

  const factories = wrapped
    .map(({ rel, code }) => `__FACTORIES.set(${JSON.stringify(rel)}, function (__exports, __require) {\n  const __ex = (patch) => Object.assign(__exports, patch)\n${code}\n})`)
    .join('\n\n')

  const tail = [
    '',
    `const __entry = __require(${JSON.stringify(ENTRY)})`,
    ...entryExports.map((exported) => `const ${exported} = __entry[${JSON.stringify(exported)}]`),
    '',
    `export { ${entryExports.join(', ')} }`,
    '',
  ].join('\n')

  const output = `${prelude}\n${factories}\n${tail}`
  fs.mkdirSync(path.dirname(OUT), { recursive: true })
  fs.writeFileSync(OUT, output, 'utf8')

  const summary = {
    modules: modules.size,
    externals: [...externals.keys()].sort(),
    bytes: fs.statSync(OUT).size,
    lines: output.split('\n').length,
    entryExports,
    out: relOf(OUT),
  }
  if (!quiet) {
    console.log(`打包完成：${summary.modules} 个模块 → ${summary.out}`)
    console.log(`  ${summary.lines} 行 / ${(summary.bytes / 1024).toFixed(1)} KB`)
    console.log(`  外部依赖：${summary.externals.join(', ')}`)
    console.log(`  入口导出：${summary.entryExports.join(', ')}`)
  }
  return summary
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) buildDist()
