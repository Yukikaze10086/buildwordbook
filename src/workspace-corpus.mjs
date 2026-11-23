/**
 * 工作区语料自动发现。
 *
 * 约定（用户侧的极简工作流）：
 *   1. 在工作区里建一个「语料」文件夹，把你的设定资料丢进去；
 *   2. 要抓的网页写成一行一个链接，放进工作区的「网页链接.txt」。
 * 插件运行时（每个会话创建）自动发现这两处并开始工作。
 *
 * 边界（与内核一致，不越权）：
 *   · 语料文件夹里的文件**不自动入库**——先生成 `worldbook.sources.json` 核对表，
 *     逐条把 `confirmed` 改为 true 后才进任何层。这是设计取舍，不是缺陷：
 *     实测存在「用户笔记 + AI 扩写」混在同一个文件里的情况，自动判据会误判。
 *   · 网页链接**不参与入库判定**（它们没有文件形态的角色问题），直接进采集；
 *     非 DeepSeek 分享的普通网页按设计进「待判」，不会污染基准层。
 */
import fs from 'node:fs'
import path from 'node:path'
import { REPO_DIR_NAME, LINKS_FILE_NAME as LAYOUT_LINKS, CONTROL_FILES as LAYOUT_CONTROL } from './workspace-layout.mjs'

/** 仓库文件夹名（相对工作区）。v3 起叫「大肥鱼仓库」（旧名「资料」由归位逻辑改名迁移）。 */
export const CORPUS_DIR_NAME = REPO_DIR_NAME

/** 网页链接文件名（相对工作区；按规格位于仓库文件夹内）。 */
export const LINKS_FILE_NAME = LAYOUT_LINKS

/**
 * 仓库内、但不作为语料采集的控制文件（含 prepare_workspace 生成的模板）。
 * 名单与 `src/workspace-layout.mjs` 单一真相保持一致 —— 旧名 `链接.txt` 也在名单里，
 * 万一同名两版并存（迁移告警的情形），旧的那份也不会被当语料读进去。
 */
export const CONTROL_FILES = LAYOUT_CONTROL

/** 支持采集的扩展名（与 pipeline 的 TEXT_EXT + 会话/归档一致）。 */
const INGESTIBLE_EXT = new Set([
  '.txt', '.md', '.markdown', '.html', '.htm', '.log', '.docx',
  '.jsonl', '.zstd', '.zip',
])

/** 忽略的噪音文件。 */
function isNoise(name) {
  return name.startsWith('.') || name.startsWith('~$') || name.endsWith('.tmp')
}

/**
 * 扫描语料文件夹（递归，跳过隐藏与临时文件）。
 * @param {string} cwd 会话工作区
 * @param {string} [dirName] 文件夹名，默认「语料」
 * @returns {{ dir: string, exists: boolean, files: string[], skipped: string[] }}
 */
export function scanCorpus(cwd, dirName = CORPUS_DIR_NAME) {
  const dir = path.resolve(cwd, dirName)
  if (!fs.existsSync(dir)) return { dir, exists: false, files: [], skipped: [] }

  const files = []
  const skipped = []
  const walk = (current) => {
    let entries
    try {
      entries = fs.readdirSync(current, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (isNoise(entry.name)) continue
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) {
        walk(full)
        continue
      }
      if (!entry.isFile()) continue
      if (CONTROL_FILES.has(entry.name)) continue
      const ext = path.extname(entry.name).toLowerCase()
      if (INGESTIBLE_EXT.has(ext)) files.push(full)
      else skipped.push(full)
    }
  }
  walk(dir)
  files.sort()
  skipped.sort()
  return { dir, exists: true, files, skipped }
}

/**
 * 解析链接文件（按规格位于语料文件夹内）：一行一个链接。
 * 容忍 `#` 注释、行内空白、以及行尾的说明文字（取第一个 http(s) 片段）。
 * @param {string} cwd 会话工作区
 * @param {{ dir?: string, file?: string }} [opts]
 * @returns {{ file: string, exists: boolean, urls: string[], invalid: string[] }}
 */
export function readLinksFile(cwd, { dir = CORPUS_DIR_NAME, file: fileName = LINKS_FILE_NAME } = {}) {
  const file = path.resolve(cwd, dir, fileName)
  if (!fs.existsSync(file)) return { file, exists: false, urls: [], invalid: [] }

  let raw = ''
  try {
    raw = fs.readFileSync(file, 'utf8')
  } catch (error) {
    return { file, exists: true, urls: [], invalid: [`读取失败：${error.message}`] }
  }

  const urls = []
  const invalid = []
  for (const line of raw.split(/\r?\n/)) {
    const text = line.trim()
    if (text === '' || text.startsWith('#')) continue
    const match = /https?:\/\/[^\s<>"'）)】]+/.exec(text)
    if (match) {
      urls.push(match[0])
    } else {
      invalid.push(text)
    }
  }
  // 去重但保序
  return { file, exists: true, urls: [...new Set(urls)], invalid }
}

/**
 * 给用户的固定提示：这条约定必须让用户一眼看到。
 */
export function corpusHint(cwd) {
  return [
    `约定：把设定资料放进工作区里的「${CORPUS_DIR_NAME}/」文件夹；`,
    `要抓的网页写进「${CORPUS_DIR_NAME}/${LINKS_FILE_NAME}」，一行一个链接。`,
  ].join('\n')
}

/**
 * 一次性发现：语料文件夹 + 链接文件。
 * @param {string} cwd 会话工作区
 * @param {{ dir?: string, file?: string }} [opts]
 */
export function discoverCorpus(cwd, opts = {}) {
  const corpus = scanCorpus(cwd, opts.dir)
  const links = readLinksFile(cwd, opts)

  const anyFiles = corpus.files.length > 0
  const anyLinks = links.urls.length > 0
  return {
    cwd,
    corpus,
    links,
    /** 是否有可做的活：两者都空就不打扰用户。 */
    hasWork: anyFiles || anyLinks,
    hint: corpusHint(cwd),
  }
}

/** 供工具/测试复用的契约说明 */
export function describeCorpusContract() {
  return {
    corpusDir: CORPUS_DIR_NAME,
    linksFile: LINKS_FILE_NAME,
    ingestibleExt: [...INGESTIBLE_EXT],
    autoIngest: false,
    note: '语料文件必须经核对表 confirmed:true 才入库；网页链接直接采集（普通网页进待判）。',
  }
}
