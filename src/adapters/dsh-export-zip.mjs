/**
 * DSH 会话导出 ZIP 适配器（`/export` 命令或会话头「下载 Session 日志」的产物）。
 *
 * 归档结构（实测自 dsh-session-log-export 的文档）：
 *   session.vN.jsonl            每个会话一份（子会话在各自目录下）
 *   files/<digest-prefix>/<digest>/<name>   通用文件（用户上传的附件）
 *   media/<attachmentId>.<ext>              图片
 *
 * 分层依据：
 *   - session.vN.jsonl 走与本地会话日志**完全相同**的解析（角色判据一致）
 *   - files/ 下的文本文件是**用户上传的资料** → 基准层（user-material），但标记建议复核
 *   - media/ 与二进制文件不解析，计入统计
 */
import fs from 'node:fs'
import path from 'node:path'
import { readZip } from '../util/zip.mjs'
import { decodeText } from './text-export.mjs'
import { ingestSessionText } from './dsh-session.mjs'
import { ROLE, KIND, makeMessage, makeSession, makeAttachment } from '../ir.mjs'

const SESSION_ENTRY = /(^|\/)session\.v\d+\.jsonl$/
const FILE_ENTRY = /(^|\/)files\//
const MEDIA_ENTRY = /(^|\/)media\//
const TEXT_LIKE = /\.(txt|md|markdown|csv|json|jsonl|html?|log|xml|ya?ml|tex)$/i

export function isExportZipEntryName(name) {
  return SESSION_ENTRY.test(name)
}

/**
 * 读一个导出 ZIP。
 * @returns {{ sessions: object[], info: object, warnings: string[] }}
 */
export function ingestExportZip(zipPath, { maxAttachmentChars = 2_000_000 } = {}) {
  const buf = fs.readFileSync(zipPath)
  const entries = readZip(buf)
  const warnings = []

  const sessionEntries = entries.filter((e) => SESSION_ENTRY.test(e.name))
  if (sessionEntries.length === 0) {
    throw new Error(
      `${path.basename(zipPath)}：压缩包内没有 session.vN.jsonl，可能不是 DSH 导出的会话日志（共 ${entries.length} 个条目）`,
    )
  }

  const fileEntries = entries.filter((e) => FILE_ENTRY.test(e.name) && !e.name.endsWith('/'))
  const mediaEntries = entries.filter((e) => MEDIA_ENTRY.test(e.name) && !e.name.endsWith('/'))
  const textFiles = fileEntries.filter((e) => TEXT_LIKE.test(e.name))
  const binaryFiles = fileEntries.filter((e) => !TEXT_LIKE.test(e.name))

  // 附件按文件名建索引，供会话里的附件引用回填路径
  const byName = new Map()
  for (const e of [...fileEntries, ...mediaEntries]) {
    const base = path.posix.basename(e.name)
    if (!byName.has(base)) byName.set(base, e.name)
  }

  const sessions = []

  for (const entry of sessionEntries) {
    const session = ingestSessionText(entry.read().toString('utf8'), {
      sourcePath: `${zipPath}!${entry.name}`,
      sourceKind: 'dsh-export-zip',
    })
    let resolved = 0
    let unresolved = 0
    for (const message of session.messages) {
      for (const attachment of message.attachments ?? []) {
        const target = byName.get(attachment.name)
        if (target) {
          attachment.path = `${zipPath}!${target}`
          resolved += 1
        } else {
          unresolved += 1
        }
      }
    }
    if (resolved || unresolved) {
      session.warnings.push(`附件引用：已定位 ${resolved} 个，未在归档中找到 ${unresolved} 个`)
    }
    sessions.push(session)
  }

  // 用户上传的文本资料 → 基准层
  for (const entry of textFiles) {
    if (entry.size > maxAttachmentChars) {
      warnings.push(`跳过过大的附件 ${path.posix.basename(entry.name)}（${entry.size} 字节）`)
      continue
    }
    const { text, encoding } = decodeText(entry.read())
    const name = path.posix.basename(entry.name)
    sessions.push(
      makeSession({
        id: `zipfile:${zipPath}!${entry.name}`,
        title: name,
        sourceKind: 'dsh-export-attachment',
        sourcePath: `${zipPath}!${entry.name}`,
        messages: [
          makeMessage({
            role: ROLE.USER,
            kind: KIND.USER_MATERIAL,
            text,
            attachments: [makeAttachment({ name, size: entry.size, path: `${zipPath}!${entry.name}` })],
            ref: { source: 'dsh-export-zip', entryName: entry.name },
            meta: { encoding, fromZip: zipPath },
          }),
        ],
        warnings: [
          '来自导出 ZIP 的用户上传文件：按「用户提供的资料」计入基准层。若其中包含 AI 生成的整理稿，请改用 segments 切分或改判角色。',
        ],
      }),
    )
  }

  if (binaryFiles.length) {
    warnings.push(`归档内有 ${binaryFiles.length} 个非文本附件未解析（仅登记引用）`)
  }
  if (mediaEntries.length) {
    warnings.push(`归档内有 ${mediaEntries.length} 个图片附件未解析（仅登记引用）`)
  }

  return {
    sessions,
    info: {
      entries: entries.length,
      sessions: sessionEntries.length,
      textAttachments: textFiles.length,
      binaryAttachments: binaryFiles.length,
      media: mediaEntries.length,
    },
    warnings,
  }
}
