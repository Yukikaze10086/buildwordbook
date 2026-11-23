/**
 * 多帧 zstd + JSONL 读取器。
 *
 * 为什么不能直接 zstdDecompressSync 整个文件：DSH 的会话日志是**追加式多帧 zstd**，
 * 解压整个缓冲区只会得到第一帧（实测只拿到会话头 192 字节）。
 * 因此这里按帧魔数扫描，逐帧解压后拼接。
 */
import fs from 'node:fs'
import zlib from 'node:zlib'

const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])

/**
 * 逐帧解压一个（可能是多帧的）zstd 缓冲区。
 * 帧魔数也可能出现在压缩载荷内部，这类候选帧解压会失败，按失败计数跳过。
 */
export function decodeZstdFrames(buf) {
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

/** 读取 .zstd 或纯文本 JSONL，统一返回 { text, frames, skipped } */
export function readTextAuto(path) {
  const buf = fs.readFileSync(path)
  if (buf.length >= 4 && buf.subarray(0, 4).equals(ZSTD_MAGIC)) {
    return decodeZstdFrames(buf)
  }
  return { text: buf.toString('utf8'), frames: 0, skipped: 0 }
}

/** JSONL 解析：坏行不抛错，计入 badLines 并保留原文，便于诊断 */
export function parseJsonl(text) {
  const events = []
  const badLines = []
  const lines = text.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]
    if (!raw.trim()) continue
    try {
      events.push(JSON.parse(raw))
    } catch {
      badLines.push({ line: i + 1, raw: raw.slice(0, 200) })
    }
  }
  return { events, badLines }
}
