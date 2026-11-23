/**
 * 极简 ZIP 读取器（只读，不写）。
 *
 * 为什么不用第三方库：DSH 导出 ZIP 与 .docx 都是 ZIP，而 Node 没有内置解压。
 * 只需中央目录 + stored/deflate 两种方法，自己实现约百行，避免给插件引入依赖
 * （bundle 声明“无依赖”才最稳）。
 *
 * 不支持 ZIP64：遇到时明确报错，而不是静默读出错数据。
 */
import fs from 'node:fs'
import zlib from 'node:zlib'

const EOCD_SIG = 0x06054b50
const CD_SIG = 0x02014b50
const LFH_SIG = 0x04034b50
const ZIP64_MARK = 0xffffffff

/** 找到并解析 End of Central Directory。 */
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

/**
 * 读取一个 ZIP 缓冲区，返回条目列表。
 * @returns {Array<{ name: string, size: number, compressedSize: number, method: number, read: () => Buffer }>}
 */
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
    // 规范要求正斜杠，但 Windows 工具（如 Compress-Archive）会写反斜杠，这里统一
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

/** 按名取一个条目（支持精确匹配与后缀匹配） */
export function zipEntry(readZipResult, name) {
  return readZipResult.find((e) => e.name === name) ?? readZipResult.find((e) => e.name.endsWith(`/${name}`))
}

/** 便捷入口：直接读文件 */
export function readZipFile(path) {
  return readZip(fs.readFileSync(path))
}

/** 列出条目名，便于诊断 */
export function listZipEntries(buf) {
  return readZip(buf).map((e) => ({ name: e.name, size: e.size, method: e.method }))
}
