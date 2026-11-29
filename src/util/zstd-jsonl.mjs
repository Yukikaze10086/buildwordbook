// * 多帧 zstd + JSONL 读取器。
// 设计说明、历史取舍与踩过的坑见 docs/代码解析.md#src-util-zstd-jsonl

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
