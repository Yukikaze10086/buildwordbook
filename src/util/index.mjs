// 面板与语料层共用的小工具（2026-12-03 由 util/{format,zip,zstd-jsonl}.mjs 合并）。
// 设计说明见 docs/代码解析.md#src-util-format / #src-util-zip / #src-util-zstd-jsonl。
// 可改：内部实现（重构 / 性能 / 注释）—— 改完跑 node scripts/check-syntax.mjs && node test/run.mjs。
// 不可改：工具名与参数、错误码、工作区目录名、台账与库结构字段；这些是对外契约（见 docs/守卫总表.md）。

import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
/* ══════════ src/util/format.mjs ══════════ */
// 面板里到处要用的两个小格式化函数（2026-11-30 合并）。
//
// 为什么单独成文件：`fmtBytes` 在 pipeline 与 panel-settings 各写了一份、`escapeCell`
// 也各一份，且两份行为已经出现细微差异（一处带 `Number.isFinite` 守卫、一处没有）。
// 这类"复制出去再各自长草"的 helper 是纯体积，不产生任何产品价值，收成一处。

/** 字节数 → 人能读的大小；非数字统一给 `—`（表格里不留 `NaN B`）。 */
export function fmtBytes(n) {
  if (!Number.isFinite(Number(n))) return '—'
  const value = Number(n)
  if (value < 1024) return `${value} B`
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`
  return `${(value / 1024 / 1024).toFixed(2)} MB`
}

export function escapeCell(value) {
  return String(value ?? '').replace(/\|/g, '\\|')
}

/* ══════════ src/util/escape.mjs（2026-12-04 合并） ══════════ */
/**
 * HTML 文本转义（`& < > "` 四个字符）。
 *
 * 为什么要收到这里：`core/export.mjs`、`mindmap.mjs`、`render/html.mjs` 各有一份实现，
 * 其中两处逐字相同、一处是箭头链 —— 三份转义规则一旦改一处就会让某个产物少转义一个字符
 * （四个产物模板共用同一条契约）。这里跟 `fmtBytes` 一样：只留一份，其余 import。
 */
export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/* ══════════ src/util/atomic-write.mjs（2026-12-04 合并） ══════════ */
/**
 * 原子写：先写同目录临时文件再 `rename`，避免"半截文件"被读到。
 *
 * 为什么要收到这里：`core/export.mjs` 的 `atomicWriteFile` 与 `panel/pipeline.mjs` 的
 * `writeText`/`writeJson` 是**同一段实现抄了三份**（mkdir → `.tmp-<pid>` → write → rename）。
 * 以后要加 `fsync`、失败清理或权限修复，改三处必然漏一处。这里是唯一实现。
 */
export function atomicWriteFile(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.tmp-${process.pid}`
  fs.writeFileSync(tmp, content, 'utf8')
  fs.renameSync(tmp, file)
  return file
}

/* ══════════ src/util/zip.mjs ══════════ */
// * 极简 ZIP 读取器（只读，不写）。
// 设计说明、历史取舍与踩过的坑见 docs/代码解析.md#src-util-zip

const EOCD_SIG = 0x06054b50
const CD_SIG = 0x02014b50
const LFH_SIG = 0x04034b50
const ZIP64_MARK = 0xffffffff

function findEndOfCentralDirectory(buf) {
  const minLen = 22
  if (buf.length < minLen) throw new Error('不是有效的 ZIP：文件过短')
  const maxComment = 0xffff
  const from = Math.max(0, buf.length - minLen - maxComment)
  for (let i = buf.length - minLen; i >= from; i--) {
    if (buf.readUInt32LE(i) !== EOCD_SIG) continue
    const commentLen = buf.readUInt16LE(i + 20)
    if (i + minLen + commentLen !== buf.length) continue
    return {
      totalEntries: buf.readUInt16LE(i + 10),
      cdSize: buf.readUInt32LE(i + 12),
      cdOffset: buf.readUInt32LE(i + 16),
    }
  }
  throw new Error('不是有效的 ZIP：找不到中央目录结尾记录')
}

export function readZip(buf) {
  const eocd = findEndOfCentralDirectory(buf)
  if (eocd.cdOffset === ZIP64_MARK || eocd.cdSize === ZIP64_MARK || eocd.totalEntries === 0xffff) {
    throw new Error('该 ZIP 使用了 ZIP64 扩展，当前读取器不支持')
  }

  const entries = []
  let p = eocd.cdOffset
  for (let i = 0; i < eocd.totalEntries; i++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== CD_SIG) {
      throw new Error(`ZIP 中央目录在第 ${i + 1} 项处损坏`)
    }
    const method = buf.readUInt16LE(p + 10)
    const compressedSize = buf.readUInt32LE(p + 20)
    const size = buf.readUInt32LE(p + 24)
    const nameLen = buf.readUInt16LE(p + 28)
    const extraLen = buf.readUInt16LE(p + 30)
    const commentLen = buf.readUInt16LE(p + 32)
    const localOffset = buf.readUInt32LE(p + 42)
    const rawName = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8')

    const name = rawName.replace(/\\/g, '/')
    p += 46 + nameLen + extraLen + commentLen

    if (compressedSize === ZIP64_MARK || size === ZIP64_MARK || localOffset === ZIP64_MARK) {
      throw new Error(`ZIP64 条目不受支持：${name}`)
    }

    entries.push({
      name,
      size,
      compressedSize,
      method,
      read() {
        return readEntry(buf, localOffset, compressedSize, size, method, name)
      },
    })
  }
  return entries
}

function readEntry(buf, localOffset, compressedSize, size, method, name) {
  if (buf.readUInt32LE(localOffset) !== LFH_SIG) throw new Error(`ZIP 局部头损坏：${name}`)
  const nameLen = buf.readUInt16LE(localOffset + 26)
  const extraLen = buf.readUInt16LE(localOffset + 28)
  const start = localOffset + 30 + nameLen + extraLen
  const raw = buf.subarray(start, start + compressedSize)
  if (method === 0) return Buffer.from(raw)
  if (method === 8) {
    const out = zlib.inflateRawSync(raw)
    if (size !== 0 && out.length !== size) {
      throw new Error(`ZIP 条目解压长度不符：${name}（期望 ${size}，实得 ${out.length}）`)
    }
    return out
  }
  throw new Error(`ZIP 条目使用了不支持的压缩方法 ${method}：${name}`)
}

export function zipEntry(readZipResult, name) {
  return readZipResult.find((e) => e.name === name) ?? readZipResult.find((e) => e.name.endsWith(`/${name}`))
}

/* ══════════ src/util/zstd-jsonl.mjs ══════════ */
// * 多帧 zstd + JSONL 读取器。
// 设计说明、历史取舍与踩过的坑见 docs/代码解析.md#src-util-zstd-jsonl

const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])

function decodeZstdFrames(buf) {
  const starts = []
  let cursor = 0
  for (;;) {
    const at = buf.indexOf(ZSTD_MAGIC, cursor)
    if (at < 0) break
    starts.push(at)
    cursor = at + 4
  }
  if (starts.length === 0) throw new Error('未找到 zstd 帧魔数：文件可能不是 zstd 格式')

  const parts = []
  let frames = 0
  let skipped = 0
  for (let i = 0; i < starts.length; i++) {
    const end = i + 1 < starts.length ? starts[i + 1] : buf.length
    try {
      parts.push(zlib.zstdDecompressSync(buf.subarray(starts[i], end)))
      frames += 1
    } catch {
      skipped += 1
    }
  }
  if (frames === 0) throw new Error('zstd 帧全部解压失败')
  return { text: Buffer.concat(parts).toString('utf8'), frames, skipped }
}

export function readTextAuto(path) {
  const buf = fs.readFileSync(path)
  if (buf.length >= 4 && buf.subarray(0, 4).equals(ZSTD_MAGIC)) {
    return decodeZstdFrames(buf)
  }
  return { text: buf.toString('utf8'), frames: 0, skipped: 0 }
}
