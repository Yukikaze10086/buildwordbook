// 发布形态（infra）：这一套守住"能上 GitHub / 进插件市场"的最小条件。
//
// 它不测业务逻辑，只测**包的样子**：清单、元信息、技能、图标、零依赖、禁止项。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))

export const suite = {
  name: 'r3/发布形态-包与市场元信息',
  layer: 'infra',
  kind: 'new',
  batch: 'R3',
  async run(t) {
    /* ── 清单基础 ──────────────────────────────────────── */
    t.eq(pkg.name, 'dsh-worldbook', '包名可发布（无 scope，已确认 npm 未占用）')
    t.eq(pkg.version, '2.1.0', '版本 2.1.0')
    t.eq(pkg.private, undefined, '没有 private:true（市场装不了私有包）')
    t.eq(pkg.type, 'module', 'ESM')
    t.eq(pkg.license, 'MIT', '有 license 字段')
    t.eq(pkg.bin, undefined, '禁止 bin 字段（禁止事项 11）')
    t.eq(pkg.dependencies, undefined, '零运行时依赖（不导入任何 @deepseek-ai/*）')
    t.eq(pkg.dsh?.bundle?.patch, './cordis.patch.yml', '声明了 bundle patch')
    t.ok(fs.existsSync(path.join(ROOT, 'cordis.patch.yml')), 'patch 文件存在')

    /* ── 发布物边界 ────────────────────────────────────── */
    const files = pkg.files ?? []
    for (const required of ['index.js', 'src', 'templates', 'locale', 'skills', 'docs', 'cordis.patch.yml', 'icon.svg', 'README.md', 'LICENSE']) {
      t.includes(files, required, `files 含 ${required}`)
    }
    t.eq(files.includes('tools'), false, '禁止 tools/ 进发布包')
    t.eq(files.includes('scripts'), false, '禁止 scripts/ 进发布包')
    t.eq(files.includes('test'), false, '测试不进发布包')
    t.ok(fs.existsSync(path.join(ROOT, 'scripts/migrate-2.1.0.mjs')), '迁移脚本在仓库里（只是不发布）')

    /* ── 市场元信息：locale 与详情图 ────────────────────── */
    for (const [locale, detail] of [['zh', 'docs/DETAIL.zh.md'], ['en', 'docs/DETAIL.md']]) {
      const file = path.join(ROOT, 'locale', `${locale}.json`)
      t.ok(fs.existsSync(file), `locale/${locale}.json 存在`)
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
      t.ok(typeof parsed.meta?.title === 'string' && parsed.meta.title.length > 1, `${locale}: meta.title 有值`)
      t.ok(typeof parsed.meta?.description === 'string' && parsed.meta.description.length > 40, `${locale}: meta.description 说明了能力`)
      t.eq(parsed.meta?.detail, detail, `${locale}: meta.detail 指向 ${detail}`)
      const doc = path.join(ROOT, detail)
      t.ok(fs.existsSync(doc), `${locale}: 详情文档存在`)
      const lines = fs.readFileSync(doc, 'utf8').trim().split('\n').filter(Boolean)
      t.eq(lines.length, 1, `${locale}: 详情文档正好一行（一张图）`)
      const match = /^!\[[^\]]+\]\(([^)]+)\)$/.exec(lines[0])
      t.ok(match, `${locale}: 是 markdown 图片行且带替代文本`)
      if (match) {
        const image = path.join(path.dirname(doc), match[1])
        t.ok(fs.existsSync(image), `${locale}: 图片 ${match[1]} 存在`)
        const svg = fs.readFileSync(image, 'utf8')
        t.match(svg, /width="640"\s+height="300"/, `${locale}: 图片尺寸 640×300`)
        t.eq(/<text|<script|<foreignObject|<style/.test(svg), false, `${locale}: 图片无文字/脚本/样式（不会因字体或主题坏掉）`)
      }
    }

    /* ── 图标 ──────────────────────────────────────────── */
    const iconPath = path.join(ROOT, pkg.icon ?? 'icon.svg')
    t.ok(fs.existsSync(iconPath), 'icon.svg 存在')
    const icon = fs.readFileSync(iconPath, 'utf8')
    t.match(icon, /^<svg[^>]+xmlns="http:\/\/www\.w3\.org\/2000\/svg"/, '图标是合法 SVG')
    t.ok(Buffer.byteLength(icon) < 256 * 1024, '图标小于 256 KiB')

    /* ── 技能 ──────────────────────────────────────────── */
    const skillFile = path.join(ROOT, 'skills/worldbook/SKILL.md')
    t.ok(fs.existsSync(skillFile), 'skills/worldbook/SKILL.md 存在')
    const skill = fs.readFileSync(skillFile, 'utf8')
    const front = /^---\n([\s\S]*?)\n---/.exec(skill)
    t.ok(front, '技能有 frontmatter')
    t.match(front[1], /^name:\s*worldbook$/m, '技能名是 kebab-case 的 worldbook')
    t.match(front[1], /^description:\s*\S+/m, '技能有 description')
    t.ok(skill.split('\n').length <= 300, 'SKILL.md ≤300 行（施工 §4）')
    t.eq(/BEGIN PRIVATE KEY|sk-[A-Za-z0-9]{16}/.test(skill), false, '技能里没有密钥样式的串')

    /* ── 本机路径不泄漏 ────────────────────────────────── */
    const leak = []
    const walk = (dir, depth = 0) => {
      if (depth > 4) return
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (['node_modules', '.git', '_tmp', '_backup', 'test'].includes(entry.name)) continue
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) walk(full, depth + 1)
        else if (/\.(js|mjs|json|yml|md|svg)$/.test(entry.name)) {
          const text = fs.readFileSync(full, 'utf8')
          if (/D:\\deepseek|C:\\Users\\22511/.test(text)) leak.push(path.relative(ROOT, full))
        }
      }
    }
    walk(ROOT)
    t.eq(leak, [], '仓库里没有本机绝对路径（发布前检查）')

    /* ── 版本一致性 ────────────────────────────────────── */
    const ddl = fs.readFileSync(path.join(ROOT, 'src/store/schema.mjs'), 'utf8')
    t.match(ddl, /app_version',\s*'2\.1\.0'|'app_version', String\(SCHEMA_VERSION\)\)|app_version/, 'schema 里带 app_version')
    t.includes(fs.readFileSync(path.join(ROOT, 'cordis.patch.yml'), 'utf8'), 'name: dsh-worldbook', 'patch 里的包名与 package.json 一致')
  },
}
