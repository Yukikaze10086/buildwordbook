// I1 别名归一的守卫（2026-12-03）。
//
// 别名是"同一实体的多种叫法"，属**结构**（db），不进 txt 字段 —— 判断 A：
// txt 管内容、db 管结构。这里钉住六件事：命中、冲突、格式、软删/恢复、台账、schema 升级。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { makeWorkspace } from '../support/workspace.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')
const load = (rel) => import(`file:///${path.join(ROOT, rel).replace(/\\/g, '/')}`)

export const suite = {
  name: 'r31/别名归一（命中 · 冲突 · 格式 · 软删恢复 · 台账 · schema v6）',
  layer: 'core',
  kind: 'new',
  batch: 'R31',
  async run(t) {
    const { invokeTool } = await load('src/tools/impl.mjs')
    const exec = (sid, cwd) => ({ agent: { session: { header: { id: sid, cwd } } } })
    const ws = await makeWorkspace({
      name: 'aliases',
      docs: [],
      features: { read: true, write: true, delete: true, validate: true, export: true },
    })
    const call = (tool, args) => invokeTool(ws.context, tool, args, exec(ws.sessionId, ws.cwd))
    try {
      /* ① create 带别名 → 回执与读取都要认 */
      const made = await call('wb_write', {
        action: 'create',
        target: { category: 'species', name: '天使' },
        markdown: '# 天使\n简介：六翼。\n详情：详情。\n',
        alias: ['炽天使', 'Seraph'],
        reason: '建条目并记两个叫法',
      })
      t.eq(made?.ok, undefined, '① wb_write 直接返回数据（不是失败回执）')
      t.includes(made?.aliases ?? [], '炽天使', '① 回执带别名')
      t.includes(made?.aliases ?? [], 'Seraph', '① 回执带英文别名')

      const byAlias = await call('wb_read', { detail: 'full', name: '炽天使' })
      t.eq(byAlias?.ref?.sid, made.sid, '① 用别名定位到同一条（且不用带 category）')
      t.includes(byAlias?.aliases ?? [], 'Seraph', '① 读回执也带别名清单')

      /* ② 别名撞别人的名字 / 撞别人的别名 */
      await call('wb_write', {
        action: 'create',
        target: { category: 'organization', name: '天界' },
        markdown: '# 天界\n简介：上层。\n详情：详情。\n',
        reason: '建第二条',
      })
      let nameConflict = null
      try {
        await call('wb_write', {
          action: 'update',
          sid: made.sid,
          baseRev: made.rev,
          markdown: '# 天使\n简介：六翼。\n详情：详情。\n',
          alias: ['天界'],
          reason: '试着撞名字',
        })
      } catch (error) {
        nameConflict = error
      }
      t.eq(nameConflict?.code, 'ALIAS_CONFLICT', '② 别名撞别人的名字要拒')

      let dupAlias = null
      try {
        await call('wb_write', {
          action: 'create',
          target: { category: 'world', name: '另一条' },
          markdown: '# 另一条\n简介：x。\n详情：y。\n',
          alias: ['炽天使'],
          reason: '试着抢别名',
        })
      } catch (error) {
        dupAlias = error
      }
      t.eq(dupAlias?.code, 'ALIAS_CONFLICT', '② 别名撞别人的别名要拒')

      /* ③ 格式与数量 */
      let badName = null
      try {
        await call('wb_write', {
          action: 'update',
          sid: made.sid,
          baseRev: made.rev,
          markdown: '# 天使\n简介：六翼。\n详情：详情。\n',
          alias: ['带/斜杠'],
          reason: '试格式',
        })
      } catch (error) {
        badName = error
      }
      t.eq(badName?.code, 'INVALID_NAME', '③ 别名里的非法字符被 name 规则拦住')

      let tooMany = null
      try {
        await call('wb_write', {
          action: 'update',
          sid: made.sid,
          baseRev: made.rev,
          markdown: '# 天使\n简介：六翼。\n详情：详情。\n',
          alias: ['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7', 'a8', 'a9'],
          reason: '试数量',
        })
      } catch (error) {
        tooMany = error
      }
      t.eq(tooMany?.code, 'INVALID_CONTENT', '③ 超过 8 个别名要拒')

      /* ④ 台账记 alias，并带 session_id */
      const dao = await load('src/store/dao.mjs')
      const aliasRev = dao.listRevisions(ws.context.db, { groupId: '00', limit: 20 }).find((row) => row.action === 'alias')
      t.ok(Boolean(aliasRev), '④ 别名写入落台账（action=alias）')
      t.eq(aliasRev?.session_id, ws.sessionId, '④ 别名台账带 session_id')

      /* ⑤ 软删后别名不再命中；恢复后回来 */
      const fresh = await call('wb_read', { detail: 'brief', sid: made.sid })
      await call('wb_delete', { sid: made.sid, baseRev: fresh.rev, reason: '暂时删掉' })
      let afterDelete = null
      try {
        await call('wb_read', { detail: 'brief', name: '炽天使' })
      } catch (error) {
        afterDelete = error
      }
      t.eq(afterDelete?.code, 'NOT_FOUND', '⑤ 条目软删后别名不再命中')
      await call('wb_restore', { sid: made.sid, reason: '恢复' })
      const back = await call('wb_read', { detail: 'brief', name: '炽天使' })
      t.eq(back?.ref?.sid, made.sid, '⑤ 恢复后别名又命中（软删保留别名）')

      /* ⑤' 删别名：wb_move{alias, remove[]}（写入是"只加"，收回走这里） */
      const removed = await call('wb_move', { action: 'alias', sid: made.sid, remove: ['Seraph'], reason: '收回英文叫法' })
      t.includes(removed?.removed ?? [], 'Seraph', '⑤ 删别名成功')
      t.eq((removed?.aliases ?? []).includes('Seraph'), false, '⑤ 删完的清单里没有它了')
      let gone = null
      try {
        await call('wb_read', { detail: 'brief', name: 'Seraph', category: 'species' })
      } catch (error) {
        gone = error
      }
      t.eq(gone?.code, 'NOT_FOUND', '⑤ 删掉的别名不再命中')

      /* ⑥ validate：别名与另一条的名字撞了要报 ALIAS_CONFLICT */
      await call('wb_write', {
        action: 'create',
        target: { category: 'history', name: '炽天使' },
        markdown: '# 炽天使\n简介：同名的新条目。\n详情：详情。\n',
        reason: '故意造一个与别名同名的条目',
      })
      const check = await call('wb_validate', { scope: 'chapter' })
      const aliasIssue = (check?.conflicts ?? []).find((item) => item.code === 'ALIAS_CONFLICT')
      t.ok(Boolean(aliasIssue), '⑥ wb_validate 报出别名与条目名冲突')

      /* ⑧ 主语纪律：正文不许用别名当第二种写法，也不许写串到别的条目 */
      await call('wb_write', {
        action: 'create',
        target: { category: 'world', name: '月神' },
        markdown: '# 月神\n简介：夜里的神。\n详情：详情。\n',
        alias: ['银月'],
        reason: '建一个带别名的条目',
      })
      await call('wb_write', {
        action: 'create',
        target: { category: 'geography', name: '夜港' },
        markdown: '# 夜港\n简介：南方的港。\n详情：银月照在港口上，渔火点点。\n',
        reason: '正文里误用了别人的别名',
      })
      const subjectCheck = await call('wb_validate', { scope: 'chapter' })
      const cross = (subjectCheck?.conflicts ?? []).find((item) => item.code === 'ALIAS_CROSS_BODY')
      t.ok(Boolean(cross), '⑧ 正文用了别人的别名 → 报 ALIAS_CROSS_BODY')
      t.eq(cross?.owner, '月神', '⑧ 回执指出别名属于哪个条目')

      const moon = await call('wb_read', { detail: 'brief', name: '月神', category: 'world' })
      await call('wb_write', {
        action: 'update',
        sid: moon.ref.sid,
        baseRev: moon.rev,
        markdown: '# 月神\n简介：银月是夜里的神。\n详情：银月升起时，银月会照亮夜港。\n',
        reason: '故意在正文里混用别名',
      })
      const ownCheck = await call('wb_validate', { scope: 'chapter' })
      const own = (ownCheck?.conflicts ?? []).find((item) => item.code === 'ALIAS_IN_BODY' && item.name === '月神')
      t.ok(Boolean(own), '⑧ 正文里混用自己的别名 → 报 ALIAS_IN_BODY')

      /* ⑦ schema v5 → v6：老库打开时自动加 aliases 表，且版本写回 6 */
      const { closeAllStores, openStore } = await load('src/store/index.mjs')
      const { SCHEMA_VERSION } = await load('src/store/schema.mjs')
      closeAllStores()
      const { DatabaseSync } = await import('node:sqlite')
      const dbFile = ws.context.paths.store
      const raw = new DatabaseSync(dbFile)
      raw.prepare("UPDATE meta SET value='5' WHERE key='schema_version'").run()
      raw.close()
      const upgraded = openStore({ file: dbFile })
      const version = upgraded.prepare("SELECT value FROM meta WHERE key='schema_version'").get()?.value
      const hasAliases = Boolean(upgraded.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='aliases'").get())
      upgraded.close()
      t.eq(Number(version), SCHEMA_VERSION, `⑦ v5 库打开后版本升到 ${SCHEMA_VERSION}`)
      t.eq(hasAliases, true, '⑦ v5 库自动补齐 aliases 表（只加表，不迁数据）')
    } finally {
      ws.cleanup()
    }
  },
}
