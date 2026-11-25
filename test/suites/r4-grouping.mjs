// 分组与产出分库（2026-11-25 用户指出的三处设计问题）。
//
//   ① 分组只覆盖投递文件、链接永远落"当前组" → 链接也要能选组、也要记进 来源分组.json
//   ② 同工作区单库 + 两组同名设定 → 产出目录里落一份**只含本组**的库（成品/<组>/设定条目.db）
//   ③ 跨组同名不再静默 → wb_validate 报 CROSS_GROUP_DUPLICATE
//   ④ 面板下拉框统一 CSS（静态守门）
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { makeWorkspace, docText } from '../support/workspace.mjs'
import { bootPlugin } from '../support/plugin.mjs'

const ROOT = new URL('../../', import.meta.url)
const load = (rel) => import(new URL(rel, ROOT).href)

const { createContext } = await load('src/core/context.mjs')
const { openStoreCached, closeAllStores } = await load('src/store/open.mjs')
const { createGroup } = await load('src/core/groups.mjs')
const { bindSession } = await load('src/core/subject.mjs')
const dao = await load('src/store/dao.mjs')
const { importSources, scanSources, confirmSelection, loadGroupMap, GROUP_MAP_FILE } = await load('src/panel/pipeline.mjs')

const call = (plugin, ws, name, args, sessionId) => plugin.call(name, args, { cwd: ws.cwd, sessionId: sessionId ?? ws.sessionId })

export const suite = {
  name: 'r4/分组与产出分库',
  layer: 'tools',
  kind: 'new',
  batch: 'R4',
  async run(t) {
    /* ── ① 链接能选组，并且真的记进分组映射 ─────────────── */
    {
      const ws = await makeWorkspace({ name: 'links-in-groups' })
      try {
        const context = createContext({ cwd: ws.cwd, mode: 'rw' })
        const group = createGroup({ db: context.db, name: '第二卷' })
        t.ok(group?.gid && group.gid !== '00', '建了第二个组')

        const imported = await importSources(context, {
          links: [{ url: 'https://example.com/外部页', name: '外部页', group: group.gid }],
        })
        t.eq(imported.ok, true, '链接导入成功')
        t.eq(imported.links[0].gid, group.gid, '链接带上了目标组（不是一律当前组）')

        const mapFile = path.join(ws.paths.logs, GROUP_MAP_FILE)
        const map = loadGroupMap(mapFile)
        t.ok(Array.isArray(map.groups[group.gid]?.urls) && map.groups[group.gid].urls.includes('https://example.com/外部页'), '来源分组.json 里记了这条链接')

        // 生成清单：链接要出现在**它自己的组**，而不是当前组
        const scanned = scanSources(createContext({ cwd: ws.cwd, mode: 'rw' }))
        const urlEntry = scanned.inventory.entries.find((entry) => entry.kind === 'url')
        t.eq(urlEntry?.gid, group.gid, '清单里这条链接落在第二卷组')

        // 提交确认之后，分组映射不能把链接丢掉
        const confirmed = confirmSelection(createContext({ cwd: ws.cwd, mode: 'rw' }), { selected: [urlEntry.id] })
        t.eq(confirmed.ok, true, '提交确认成功')
        const after = loadGroupMap(mapFile)
        t.ok(Array.isArray(after.groups[group.gid]?.urls) && after.groups[group.gid].urls.includes('https://example.com/外部页'), '确认之后链接仍在分组映射里')
      } finally {
        closeAllStores()
        ws.cleanup()
      }
    }

    /* ── ②③ 跨组同名：验证提示 + 产出按组落库 ────────────── */
    {
      const ws = await makeWorkspace({ name: 'same-name-groups', features: { validate: true, export: true, read: true, write: true, search: true } })
      try {
        const plugin = await bootPlugin({ dataDir: ws.dataDir })
        const db = openStoreCached({ file: ws.paths.store })
        const second = createGroup({ db, name: '第二卷' })
        bindSession(ws.dataDir, 'sess-second', second.gid)

        const first = await call(plugin, ws, 'wb_write', {
          action: 'create',
          target: { category: 'species', name: '天使' },
          markdown: docText({ title: '天使', detail: '主卷里的天使：情绪驱动。' }),
          reason: '主卷',
        })
        const other = await call(plugin, ws, 'wb_write', {
          action: 'create',
          target: { category: 'species', name: '天使' },
          markdown: docText({ title: '天使', detail: '第二卷里的天使：血统驱动。' }),
          reason: '第二卷',
        }, 'sess-second')
        t.eq(first.ok, true, '主卷写入成功')
        t.eq(other.ok, true, '第二卷写入成功（同名不冲突）')

        // ③ 校验里必须提示"跨组同名"，而不是沉默
        const checked = await call(plugin, ws, 'wb_validate', { scope: 'chapter' }, 'sess-second')
        t.eq(checked.ok, true, '第二卷校验可跑')
        const dup = (checked.data.conflicts ?? []).find((item) => item.code === 'CROSS_GROUP_DUPLICATE')
        t.ok(dup, '报了 CROSS_GROUP_DUPLICATE（同名条设定分布在多个组）')
        t.eq(dup?.groups?.includes('00') && dup?.groups?.includes(second.gid), true, '提示里写清是哪几个组')

        // ② 导出第二卷：产出目录里要有一份**只含本组**的库
        const exported = await call(plugin, ws, 'wb_export', { format: 'json', outDir: '大肥鱼工作室/成品' }, 'sess-second')
        t.eq(exported.ok, true, '第二卷导出成功')
        t.eq(exported.data.group, second.gid, '回执标明导出的是第二卷')
        const storeRel = exported.data.store?.path
        t.ok(storeRel, '回执带产出库路径')
        const storeAbs = path.join(ws.cwd, storeRel)
        t.ok(fs.existsSync(storeAbs), '成品/<组>/设定条目.db 真的落盘')
        t.ok(storeAbs.includes(second.gid) || storeAbs.includes('第二卷'), '库落在第二卷的产出目录里（不是工作区根）')

        const snap = new DatabaseSync(storeAbs, { readOnly: true })
        const rows = snap.prepare('SELECT sid, name, group_id, deleted_at FROM entries').all()
        const groups = snap.prepare('SELECT gid FROM groups').all()
        snap.close()
        t.eq(rows.length, 1, '产出库里只有 1 条（本组）')
        t.eq(rows[0].name, '天使', '就是那条同名设定')
        t.eq(rows[0].group_id, second.gid, '它的 group_id 是第二卷')
        t.eq(rows.some((row) => row.sid === first.data.sid), false, '主卷那条同名设定**没有**混进产出库')
        t.eq(groups.map((row) => row.gid), [second.gid], '产出库里也只有本组一行（groups 表）')
      } finally {
        closeAllStores()
        ws.cleanup()
      }
    }

    /* ── ④ 下拉框 CSS 统一（静态守门）──────────────────────── */
    {
      const client = fs.readFileSync(new URL('../../client.js', import.meta.url), 'utf8')
      t.includes(client, '.wb-select,.wb-dirSelect{box-sizing:border-box', '两种下拉共用同一条基础样式')
      t.includes(client, '.wb-select{flex:none;max-width:140px}', '窄的那档只差宽度')
      t.includes(client, '.wb-dirSelect{flex:1;width:100%;min-width:0}', '宽的那档只差宽度')
      t.eq(
        client.includes('.wb-dirSelect{flex:1;width:100%;min-width:0;padding:5px 8px'),
        false,
        '目录下拉不再自己重写一套颜色/内边距（统一到共用样式）',
      )
    }
  },
}
