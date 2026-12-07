// 工作区语料自动发现。
// 设计说明、历史取舍与踩过的坑见 docs/代码解析.md#src-workspace-corpus
// 可改：内部实现（重构 / 性能 / 注释）—— 改完跑 node scripts/check-syntax.mjs && node test/run.mjs。
// 不可改：工具名与参数、错误码、工作区目录名、台账与库结构字段；这些是对外契约（见 docs/守卫总表.md）。

import fs from 'node:fs'
import path from 'node:path'
import { REPO_DIR_NAME, LINKS_FILE_NAME as LAYOUT_LINKS, CONTROL_FILES as LAYOUT_CONTROL } from './workspace-layout.mjs'

const CORPUS_DIR_NAME = REPO_DIR_NAME

export const LINKS_FILE_NAME = LAYOUT_LINKS

export const CONTROL_FILES = LAYOUT_CONTROL

const INGESTIBLE_EXT = new Set([
  '.txt', '.md', '.markdown', '.html', '.htm', '.log', '.docx',
  '.jsonl', '.zstd', '.zip',
])

function isNoise(name) {
  return name.startsWith('.') || name.startsWith('~$') || name.endsWith('.tmp')
}

function scanCorpus(cwd, dirName = CORPUS_DIR_NAME) {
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

function readLinksFile(cwd, { dir = CORPUS_DIR_NAME, file: fileName = LINKS_FILE_NAME } = {}) {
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

  return { file, exists: true, urls: [...new Set(urls)], invalid }
}

function corpusHint(cwd) {
  return [
    `约定：把设定资料放进工作区里的「${CORPUS_DIR_NAME}/」文件夹；`,
    `要抓的网页写进「${CORPUS_DIR_NAME}/${LINKS_FILE_NAME}」，一行一个链接。`,
  ].join('\n')
}

export function discoverCorpus(cwd, opts = {}) {
  const corpus = scanCorpus(cwd, opts.dir)
  const links = readLinksFile(cwd, opts)

  const anyFiles = corpus.files.length > 0
  const anyLinks = links.urls.length > 0
  return {
    cwd,
    corpus,
    links,

    hasWork: anyFiles || anyLinks,
    hint: corpusHint(cwd),
  }
}
