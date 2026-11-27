// 资料库（参考书）的界面接口。蒸馏另在 distill.ts。
// 参考书改了（导入、删除、改档案）通知别的窗口刷新；删除进系统废纸篓，不直接删。

import { BrowserWindow, dialog, ipcMain, shell } from 'electron'
import { basename } from 'node:path'
import { REF_PARTS, type ModelRef, type RefBookInfo, type RefPart, type RefProgress, type Usage } from '@shared/types'
import * as library from '../library'
import { getProvider } from '../store'
import { createChatModel, protocolFor } from '../llm/models'
import { errText } from '../llm/errors'
import { notifyOthers, sendAll } from '../windows'
import { distillPart, distillSize } from './distill'
import {
  chapterList,
  forgetRef,
  getRef,
  importRef,
  listRefs,
  readProfile,
  readRefChapter,
  refInfo,
  updateRef,
  writeProfile,
} from './store'

/** 正在蒸馏的：参考书 id → 停止用的开关和进度（关掉资料库再打开还能接上） */
const jobs = new Map<string, { ctrl: AbortController; progress: RefProgress }>()

function report(p: RefProgress) {
  const job = jobs.get(p.id)
  if (job) job.progress = p
  sendAll('refs:progress', p)
}

const root = () => library.libraryRoot()

export function registerRefsIpc() {
  ipcMain.handle('refs:list', () => listRefs(root()).map(refInfo))

  ipcMain.handle('refs:import', async (e) => {
    const win = BrowserWindow.fromWebContents(e.sender)
    const opts = {
      title: '导入参考书',
      buttonLabel: '导入',
      properties: ['openFile', 'multiSelections'] as ('openFile' | 'multiSelections')[],
      filters: [{ name: '小说文本（txt、md）', extensions: ['txt', 'md'] }],
    }
    const picked = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    const imported: RefBookInfo[] = []
    const errors: string[] = []
    if (picked.canceled) return { imported, errors }
    for (const f of picked.filePaths) {
      try {
        imported.push(refInfo(importRef(root(), f)))
      } catch (err) {
        errors.push(`${basename(f)}：${errText(err)}`)
      }
    }
    if (imported.length) notifyOthers(e.sender, { type: 'refs' })
    return { imported, errors }
  })

  ipcMain.handle('refs:chapters', (_e, id: string) => chapterList(getRef(root(), id)))
  ipcMain.handle('refs:chapter', (_e, id: string, n: number) => readRefChapter(getRef(root(), id), n))
  ipcMain.handle('refs:profile', (_e, id: string, part: RefPart) => readProfile(getRef(root(), id), part))

  ipcMain.handle('refs:saveProfile', (e, id: string, part: RefPart, text: string) => {
    const r = refInfo(writeProfile(getRef(root(), id), part, text))
    notifyOthers(e.sender, { type: 'refs' })
    return r
  })

  ipcMain.handle('refs:update', (e, id: string, patch: { title?: string; author?: string; names?: string[] }) => {
    const clean: { title?: string; author?: string; names?: string[] } = {}
    if (patch.title?.trim()) clean.title = patch.title.trim()
    if (patch.author !== undefined) clean.author = patch.author.trim() || undefined
    // 专有名词表：作者删掉混进来的普通词（「教会」「筑基」这种别的书也常用的）
    if (patch.names) clean.names = [...new Set(patch.names.map((n) => n.trim()).filter((n) => n.length >= 2))]
    const r = refInfo(updateRef(getRef(root(), id), clean))
    notifyOthers(e.sender, { type: 'refs' })
    return r
  })

  // 删除：进系统废纸篓；哪本书参考了它，也一起去掉
  ipcMain.handle('refs:delete', async (e, id: string) => {
    const ref = getRef(root(), id)
    // 正在蒸馏的先停掉，别往废纸篓里的目录写档案
    jobs.get(id)?.ctrl.abort()
    await shell.trashItem(ref.dir)
    forgetRef(ref)
    for (const b of library.listBooks()) {
      if (!b.refs) continue
      const next = Object.fromEntries(
        Object.entries(b.refs).map(([k, ids]) => [k, (ids ?? []).filter((x) => x !== id)]),
      )
      if (JSON.stringify(next) !== JSON.stringify(b.refs)) library.updateBook(b.id, { refs: next })
    }
    notifyOthers(e.sender, { type: 'refs' })
    notifyOthers(e.sender, { type: 'books' })
  })

  ipcMain.handle('refs:reveal', async (_e, id: string) => {
    await shell.openPath(getRef(root(), id).dir)
  })

  // ── 蒸馏 ──

  /** 每份档案要读多少字（界面上先告诉作者大概要多少用量） */
  ipcMain.handle('refs:estimate', (_e, id: string) => {
    const ref = getRef(root(), id)
    return REF_PARTS.map((part) => ({ part, chars: distillSize(ref, part) }))
  })

  ipcMain.handle('refs:running', () => [...jobs.values()].map((j) => j.progress))

  ipcMain.handle('refs:abort', (_e, id: string) => jobs.get(id)?.ctrl.abort())

  /** 按顺序写几份档案；写好一份存一份，中途停了已经写好的留着 */
  ipcMain.handle('refs:distill', async (_e, id: string, model: ModelRef, parts: RefPart[]) => {
    if (jobs.has(id)) throw new Error('这本书正在蒸馏')
    const ctrl = new AbortController()
    let ref = getRef(root(), id)
    jobs.set(id, { ctrl, progress: { id, part: parts[0], index: 0, total: parts.length, chars: 0 } })
    const { config, apiKey } = getProvider(model.providerId)
    const llm = createChatModel(config, apiKey, model.model, protocolFor(config, model.model))
    let usage: Usage | undefined
    let removed = 0
    const done: RefPart[] = []
    try {
      for (const [index, part] of parts.entries()) {
        report({ id, part, index, total: parts.length, chars: 0 })
        const r = await distillPart(llm, ref, part, {
          signal: ctrl.signal,
          onChars: (chars) => report({ id, part, index, total: parts.length, chars }),
        })
        ref = writeProfile(ref, part, r.text)
        ref = updateRef(ref, { distilledWith: model.model, ...(r.names && { names: r.names }) })
        if (r.usage)
          usage = { input: (usage?.input ?? 0) + r.usage.input, output: (usage?.output ?? 0) + r.usage.output }
        removed += r.removed
        done.push(part)
        notifyOthers(null, { type: 'refs' })
      }
      return { done, usage, removed }
    } catch (err) {
      if (ctrl.signal.aborted) return { done, usage, removed, stopped: true }
      throw err
    } finally {
      jobs.delete(id)
      sendAll('refs:progress', {
        id,
        part: parts[0],
        index: parts.length,
        total: parts.length,
        chars: 0,
        finished: true,
      } satisfies RefProgress)
    }
  })
}
