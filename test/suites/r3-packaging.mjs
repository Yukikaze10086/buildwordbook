// 发布形态（infra）：这一套守住"能上 GitHub / 进插件市场"的最小条件。
//
// 它不测业务逻辑，只测**包的样子**：清单、元信息、技能、图标、零依赖、禁止项。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { leaksIn } from '../support/leak-patterns.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))

export const suite = {
  name: 'r3/发布形态-包与市场元信息',
  layer: 'infra',
  kind: 'new',
  batch: 'R3',
  async run(t) {
    /* ── 清单基础 ──────────────────────────────────────── */
    t.eq(pkg.name, 'dsh-build-worldbook', '包名与 patch/README 一致（⚠️ npm 上 dsh-worldbook 已被他人占用，发布前必须改名或加 scope，见 报告/交接-世界书插件-2026-12-03-全量.md §5）')
    t.eq(pkg.version, '2.1.0', '版本 2.1.0')
    t.eq(pkg.private, undefined, '没有 private:true（市场装不了私有包）')
    t.eq(pkg.type, 'module', 'ESM')
    t.eq(pkg.license, 'AGPL-3.0-or-later', 'license 字段是 AGPL-3.0-or-later')
    const licenseText = fs.readFileSync(path.join(ROOT, 'LICENSE'), 'utf8')
    t.includes(licenseText, 'GNU AFFERO GENERAL PUBLIC LICENSE', 'LICENSE 是 AGPL 全文（不是一句声明）')
    t.includes(licenseText, 'Remote Network Interaction', 'LICENSE 含 §13 网络条款（AGPL 的关键区别）')
    t.eq(pkg.bin, undefined, '禁止 bin 字段（禁止事项 11）')
    t.eq(pkg.dependencies, undefined, '零运行时依赖（不导入任何 @deepseek-ai/*）')
    t.eq(pkg.dsh?.bundle?.patch, './cordis.patch.yml', '声明了 bundle patch')
    t.ok(fs.existsSync(path.join(ROOT, 'cordis.patch.yml')), 'patch 文件存在')

    /* ── 发布物边界 ────────────────────────────────────── */
    const files = pkg.files ?? []
    for (const required of ['dist', 'index.js', 'templates', 'locale', 'skills', 'docs', 'cordis.patch.yml', 'icon.svg', 'README.md', 'LICENSE']) {
      t.includes(files, required, `files 含 ${required}`)
    }
    t.eq(files.includes('tools'), false, '禁止 tools/ 进发布包')
    // W-22（拍板 A）：迁移脚本**随包发布** —— 2.0 工作区只能靠它升级，而安装说明与
    // schema 的错误提示都在教用户跑 `node scripts/migrate-2.1.0.mjs`。
    t.eq(files.includes('scripts'), true, 'scripts/ 随发布包发出（迁移脚本要能用）')
    t.eq(files.includes('test'), true, '测试随包发布（2026-12-04：用户机器上可跑 node test/run.mjs 自证）')
    t.ok(fs.existsSync(path.join(ROOT, 'scripts/migrate-2.1.0.mjs')), '迁移脚本在仓库里')
    // 三处口径必须一致：files 里有 scripts + 安装说明/README 都指向它
    const installDoc = fs.readFileSync(path.join(ROOT, '安装说明.md'), 'utf8')
    t.includes(installDoc, 'node scripts/migrate-2.1.0.mjs', '安装说明教用户跑迁移脚本（与 files 一致）')
    const readmeZh = fs.readFileSync(path.join(ROOT, 'README.zh.md'), 'utf8')
    t.eq(/迁移脚本（不进发布包）/.test(readmeZh), false, 'README 不再自相矛盾地说"不进发布包"')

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
    /**
     * 扫描范围**含 test/**。
     *
     * 以前这里把 test 也 skip 掉了，于是测试里写死的本机路径
     * （r4-panel 里那条被转义的仓库根）从来没被这条守卫看见过 —— 守卫和盲区一起交了出去。
     */
    const leaks = []
    const SKIP_DIRS = new Set(['node_modules', '.git', '_tmp', '_backup', 'dist'])
    const LEAK_ROOTS = [ROOT, path.resolve(ROOT, '..'), path.resolve(ROOT, '..', '..')]
    const walk = (dir, depth = 0) => {
      if (depth > 6) return
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (SKIP_DIRS.has(entry.name)) continue
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) walk(full, depth + 1)
        else if (/\.(js|mjs|json|yml|md|svg|txt)$/.test(entry.name)) {
          const hits = leaksIn(fs.readFileSync(full, 'utf8'), { roots: LEAK_ROOTS })
          if (hits.length > 0) leaks.push(`${path.relative(ROOT, full)}（${hits.map((hit) => hit.kind).join('、')}）`)
        }
      }
    }
    walk(ROOT)
    t.eq(leaks, [], '仓库里没有本机绝对路径（发布前检查：含 test/）')

    /**
     * 守卫**自身**必须被证明有效。
     *
     * 教训：这条正则曾要求两个反斜杠，判定了一整轮都没命中过任何东西，测试却一直是绿的。
     * 所以这里喂几个必须命中的样本 —— 正则写坏就当场红，而不是静默失效。
     *
     * 样本**运行时拼接**：写死字面量的话，这个文件本身会被上面那条守卫判成泄漏（自指）。
     */
    const BS = String.fromCharCode(92)
    const sampleAbs = ['C:', 'Users', 'alice', 'proj', 'a.txt'].join(BS)
    const sampleEscaped = ['D:', '', 'deepseek', '', 'x'].join(BS)
    const sampleHome = ['', 'home', 'bob', 'notes.md'].join('/')
    const sampleUsers = ['', 'Users', 'carol', 'x'].join('/')
    t.ok(leaksIn(sampleAbs).length > 0, '守卫能命中「盘符 + Users + 用户名」形态')
    t.ok(leaksIn(sampleHome).length > 0, '守卫能命中 Linux 家目录形态')
    t.ok(leaksIn(sampleUsers).length > 0, '守卫能命中 macOS 家目录形态')
    t.ok(
      leaksIn(sampleEscaped, { roots: [['D:', 'deepseek'].join(BS)] }).length > 0,
      '守卫能命中转义形态的仓库根（双反斜杠写法）',
    )
    t.eq(leaksIn('普通正文，没有任何路径', { roots: [['D:', 'nowhere'].join(BS)] }).length, 0, '守卫不误报普通正文')

    /* ── 精选列表（dsh-market 的真实收录口）────────────────── */
    const entryFile = path.join(ROOT, 'docs/awesome-dsh-plugin-entry.yml')
    t.ok(fs.existsSync(entryFile), '精选列表条目模板存在（docs/awesome-dsh-plugin-entry.yml）')
    if (fs.existsSync(entryFile)) {
      const entry = fs.readFileSync(entryFile, 'utf8')
      const categoryList = ['agi', 'ui', 'usage', 'theme', 'model', 'identity', 'session', 'memory', 'tools', 'wsl', 'browser', 'vision', 'voice', 'docs', 'skill', 'workflow', 'git', 'notify', 'dev', 'security', 'remote', 'market', 'fun']
      for (const key of ['url:', 'name:', 'category:', 'description:', 'icon:']) {
        t.includes(entry, key, `条目含必填键 ${key}`)
      }
      const category = /^category:\s*(\S+)/m.exec(entry)?.[1] ?? ''
      t.includes(categoryList, category, `category「${category}」在官方取值列表内`)
      t.match(entry, /^\s+en:\s*'?.+'?$/m, '条目有 description.en（唯一必填的翻译）')
      t.match(entry, /^\s+zh:\s*'?.+'?$/m, '条目有 description.zh（可选，但不该缺）')
      t.eq(/^\s*en:.*[^.'"]$/m.test(entry), false, 'description.en 以句点结尾（列表要求）')
      t.eq(/^\s*npm:/m.test(entry), false, '条目里没有手写 npm: 键（会被校验拒绝）')
      t.match(entry, /icon:\s*https:\/\/raw\.githubusercontent\.com\/.+\/assets\/icon-180\.png/, 'icon 是 GitHub 托管的 PNG（SVG 会被拒）')
    }

    /* ── 市场卡片图标：必须是位图 ──────────────────────────── */
    const iconPng = path.join(ROOT, 'assets/icon-180.png')
    t.ok(fs.existsSync(iconPng), 'assets/icon-180.png 存在（市场卡片只收 png/jpg/webp）')
    if (fs.existsSync(iconPng)) {
      const bytes = fs.readFileSync(iconPng)
      t.eq(bytes.subarray(1, 4).toString('latin1'), 'PNG', '图标是真正的 PNG 字节（不是改了扩展名的 SVG）')
      t.eq(bytes.readUInt32BE(16), 180, '图标宽 180')
      t.eq(bytes.readUInt32BE(20), 180, '图标高 180')
      t.ok(bytes.length < 200 * 1024, '图标小于 200 KiB')
    }

    /* ── 上架截图：1–8 张真实位图 ──────────────────────────── */
    // 面板早就做完了，"没有图"不再是合格而是待办：文件不在先记 skip；文件在就必须符合上架要求。
    const shotsFile = path.join(ROOT, 'screenshots.json')
    if (!fs.existsSync(shotsFile)) {
      t.skip('screenshots.json', 'PENDING: 需要实机截图')
    } else {
      let shots = null
      let parsed = false
      try {
        shots = JSON.parse(fs.readFileSync(shotsFile, 'utf8'))
        parsed = true
      } catch (err) {
        t.ok(false, `screenshots.json: 不是合法 JSON（${err?.message ?? err}）`)
      }
      if (parsed) {
        t.eq(shots?.version, pkg.version, `screenshots.json: version 与 package.json 一致（${pkg.version}）`)
        const list = shots?.screenshots
        t.ok(Array.isArray(list), 'screenshots.json: screenshots 是数组')
        if (Array.isArray(list)) {
          t.ok(list.length >= 1 && list.length <= 8, `screenshots.json: 截图 1–8 张（现在是 ${list.length} 张）`)
          list.forEach((shot, index) => {
            const n = index + 1
            const raw = typeof shot?.path === 'string' ? shot.path.trim() : ''
            t.ok(raw.length > 0, `screenshots.json: 第 ${n} 张图有 path`)
            if (!raw) return
            // 相对仓库根与绝对路径都收：上架时手工写、脚本生成都可能。
            const file = path.isAbsolute(raw) ? raw : path.join(ROOT, raw)
            const exists = fs.existsSync(file)
            t.ok(exists, `screenshots.json: 第 ${n} 张图 ${raw} 存在`)
            if (!exists) return
            t.match(path.extname(file).toLowerCase(), /^\.(png|jpg|jpeg)$/, `screenshots.json: 第 ${n} 张图是 .png/.jpg/.jpeg（现在是 ${path.extname(file) || '无扩展名'}）`)
            const bytes = fs.statSync(file).size
            t.ok(bytes > 10240, `screenshots.json: 第 ${n} 张图只有 ${bytes} 字节，不像真截图`)
          })
        }
      }
    }

    /* ── 发布前必须替换的占位 ──────────────────────────────── */
    const placeholders = []
    if (!pkg.repository) placeholders.push('package.json 缺 repository（npm 包与精选条目靠它关联）')
    else if (/OWNER/.test(JSON.stringify(pkg.repository))) placeholders.push('package.json 的 repository 里还有 OWNER')
    for (const relative of ['docs/awesome-dsh-plugin-entry.yml', 'docs/official-market-index.example.json']) {
      const file = path.join(ROOT, relative)
      if (fs.existsSync(file) && /OWNER/.test(fs.readFileSync(file, 'utf8'))) placeholders.push(`${relative} 里还有 OWNER`)
    }
    // 原来写的是 `t.ok(true, …)`（恒真，永远绿）。改成对占位清单本身断言：
    // 有占位就是红，没占位才绿 —— 发布前忘替换会被这条抓住。
    t.eq(
      placeholders.length,
      0,
      placeholders.length === 0 ? '发布占位已全部替换' : `发布前待替换 ${placeholders.length} 处：${placeholders.join('；')}`,
    )
    for (const item of placeholders) t.skip('发布前待替换', item)

    /* ── 版本一致性 ────────────────────────────────────── */
    const ddl = fs.readFileSync(path.join(ROOT, 'src/store/schema.mjs'), 'utf8')
    t.match(ddl, /app_version',\s*'2\.1\.0'|'app_version', String\(SCHEMA_VERSION\)\)|app_version/, 'schema 里带 app_version')
    t.includes(fs.readFileSync(path.join(ROOT, 'cordis.patch.yml'), 'utf8'), 'name: dsh-build-worldbook', 'patch 里的包名与 package.json 一致')
  },
}
