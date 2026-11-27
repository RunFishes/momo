import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  nativeImage,
  nativeTheme,
  shell,
  type WebContents,
} from 'electron'
import { copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { join } from 'node:path'
import { APP_ID, APP_NAME, DATA_DIR } from '@shared/brand'
import type { ChapterStatus, ChatRequest, CodexKind, EntryPreset, ProviderInput, UiEvent } from '@shared/types'
import * as store from './store'
import * as library from './library'
import { deleteBookBlock, type BookSummary } from '../shared/bookdelete'
import * as content from './content'
import * as snapshots from './snapshots'
import * as runlog from './runlog'
import { readSettings, writeSettings } from './settings'
import * as proposals from './proposals'
import type { ProposalOutcome } from '@shared/types'
import { PRESETS } from './llm/presets'
import { fetchModels, testProvider } from './llm/probe'
import { abortChat, isBookRunning, liveReply, runChat } from './agent/run'
import { installMenu } from './menu'
import { currentZoom, setZoom, stepZoom } from './zoom'
import {
  createMainWindow,
  dockAgent,
  focusAgent,
  focusMain,
  isAgentOut,
  notifyOthers,
  openAgentWindow,
  sendAll,
  sendToMain,
} from './windows'
import { registerRefsIpc } from './refs/ipc'

// 数据目录钉在「应用数据/momo」：不钉的话它跟着软件的名字走，会变成中文的「墨墨」。
// STUDIO_USER_DATA 是测试用的：换一个数据目录跑，不碰真的服务商配置和书库
app.setPath('userData', process.env.STUDIO_USER_DATA || join(app.getPath('appData'), DATA_DIR))
// Windows：告诉系统这个进程是哪个程序（和 electron-builder.yml 的 appId 一致），
// 不然装好以后任务栏上固定的图标和正在运行的窗口会被当成两个程序
if (process.platform === 'win32') app.setAppUserModelId(APP_ID)
const execFileAsync = promisify(execFile)

// 每本书本次运行只迁移一次（迁移本身也是幂等的）
const migrated = new Set<string>()
function bookOf(id: string) {
  const book = library.getBook(id)
  if (migrated.has(id)) return book
  migrated.add(id)
  const next = content.migrateBook(book)
  // 旧版本不作废提议：同一处已经用了别的提议、自己还挂着待审的，打开书时整理一次
  try {
    proposals.retireSuperseded(next)
  } catch (e) {
    console.warn('整理旧提议没成功', e)
  }
  return next
}

function registerIpc() {
  registerRefsIpc()
  ipcMain.handle('presets', () => PRESETS)
  ipcMain.handle('providers:list', () => store.listProviders())
  // 改了数据的：做完告诉别的窗口一声（会话可能拉成了独立窗口，两边各有一份列表）
  ipcMain.handle('providers:save', (e, input: ProviderInput) => {
    const p = store.saveProvider(input)
    notifyOthers(e.sender, { type: 'providers' })
    return p
  })
  ipcMain.handle('providers:delete', (e, id: string) => {
    store.deleteProvider(id)
    notifyOthers(e.sender, { type: 'providers' })
  })
  ipcMain.handle('providers:models', (_e, input: ProviderInput) => {
    const { config, apiKey } = store.resolveInput(input)
    return fetchModels(config, apiKey)
  })
  ipcMain.handle('providers:test', (_e, input: ProviderInput, model: string) => {
    const { config, apiKey } = store.resolveInput(input)
    return testProvider(config, apiKey, model)
  })
  ipcMain.handle('library:root', () => library.libraryRoot())
  ipcMain.handle('zoom:get', () => currentZoom())
  ipcMain.handle('zoom:set', (_e, factor: number) => setZoom(factor))
  ipcMain.handle('zoom:step', (_e, dir: 1 | -1) => stepZoom(dir))
  // 会话独立窗口
  ipcMain.handle('agent:isOut', () => isAgentOut())
  ipcMain.handle('agent:pop', () => openAgentWindow())
  ipcMain.handle('agent:dock', () => void dockAgent())
  ipcMain.handle('agent:focus', () => focusAgent())
  ipcMain.handle('agent:openProposal', (_e, p: { bookId: string; id: string; path: string }) => {
    sendToMain({ type: 'open-proposal', ...p })
    focusMain()
  })
  ipcMain.on('ui:broadcast', (e, ev: UiEvent) => notifyOthers(e.sender, ev))
  // 页面里的 navigator.clipboard 在窗口没焦点时会静默失败，复制统一走系统剪贴板
  ipcMain.handle('clipboard:write', (_e, text: string) => clipboard.writeText(text))
  ipcMain.handle('books:update', (e, id: string, patch) => booksChanged(e.sender, library.updateBook(id, patch)))
  ipcMain.handle('books:cover', (_e, id: string) => library.readCover(id))
  // 选封面时读图片：交给系统解码，HEIC、TIFF 这些浏览器认不了的也能用；太大的先缩到 2400 以内
  ipcMain.handle('image:toDataUrl', async (_e, path: string) => {
    let img = nativeImage.createFromPath(path)
    // 自带解码只认 PNG/JPG；HEIC（iPhone 照片）、TIFF 这些在 Mac 上用系统自带的 sips 按原分辨率转。
    // 不用快速查看（createThumbnailFromPath）：它解不出内容时会交回一个文件图标，会被当成封面存下来
    if (img.isEmpty() && process.platform === 'darwin') {
      const out = join(app.getPath('temp'), `studio-cover-${Date.now()}.jpg`)
      try {
        await execFileAsync('sips', ['-s', 'format', 'jpeg', '-Z', '2400', path, '--out', out], { timeout: 20_000 })
        img = nativeImage.createFromPath(out)
      } catch {
        /* 转不了就走下一条路 */
      } finally {
        rmSync(out, { force: true })
      }
    }
    if (img.isEmpty()) throw new Error('这个文件读不出图片，换成 JPG 或 PNG 试试')
    const { width, height } = img.getSize()
    const k = 2400 / Math.max(width, height)
    if (k < 1) img = img.resize({ width: Math.round(width * k), height: Math.round(height * k), quality: 'best' })
    return `data:image/jpeg;base64,${img.toJPEG(92).toString('base64')}`
  })
  ipcMain.handle('books:setCover', (e, id: string, dataUrl: string) =>
    booksChanged(e.sender, library.setCover(id, dataUrl)),
  )
  ipcMain.handle('books:removeCover', (e, id: string) => booksChanged(e.sender, library.removeCover(id)))
  ipcMain.handle('books:exportCover', async (_e, id: string) => {
    const book = library.getBook(id)
    if (!book.cover) return null
    const r = await dialog.showSaveDialog({
      title: '导出封面',
      defaultPath: `${book.name}-封面.jpg`,
      filters: [{ name: 'JPEG', extensions: ['jpg'] }],
    })
    if (r.canceled || !r.filePath) return null
    copyFileSync(join(book.dir, book.cover), r.filePath)
    return r.filePath
  })
  ipcMain.handle('publish:export', async (_e, files: { name: string; text: string }[], bom: boolean) => {
    const r = await dialog.showOpenDialog({
      title: '导出到哪个文件夹',
      properties: ['openDirectory', 'createDirectory'],
    })
    if (r.canceled || !r.filePaths[0]) return null
    const dir = r.filePaths[0]
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
    for (const f of files) {
      const name = f.name.replace(/[\\/:*?"<>|]/g, '_')
      writeFileSync(join(dir, name), (bom ? '\uFEFF' : '') + f.text, 'utf8')
    }
    return dir
  })
  ipcMain.handle('publish:mark', (_e, id: string, path: string, platform: string) => {
    const book = bookOf(id)
    content.markPublished(book, path, platform)
    snapshots.saveSnapshot(book, path, 'milestone', undefined, `已发${platform}`)
  })
  ipcMain.handle('content:tree', (_e, id: string) => content.readTree(bookOf(id)))
  ipcMain.handle('content:read', (_e, id: string, path: string) => content.readDoc(bookOf(id), path))
  ipcMain.handle('content:write', (_e, id: string, path: string, text: string) =>
    content.writeDoc(bookOf(id), path, text),
  )
  ipcMain.handle('content:writeBody', (_e, id: string, path: string, body: string) =>
    content.writeBody(bookOf(id), path, body),
  )
  ipcMain.handle('content:stats', (_e, id: string) => content.readStats(bookOf(id)))
  // 生成日志（runlog.ts）：会话里每条回复下面「日志」点开看
  ipcMain.handle('log:turn', (_e, id: string, requestId: string, at: number) =>
    runlog.readRunLog(bookOf(id), requestId, at),
  )
  ipcMain.handle('log:openFolder', async (_e, id: string) => {
    const dir = runlog.logDir(bookOf(id))
    mkdirSync(dir, { recursive: true })
    await shell.openPath(dir)
  })
  ipcMain.handle('log:openDetail', async (_e, id: string, requestId: string) => {
    const file = runlog.detailFile(bookOf(id), requestId)
    if (!existsSync(file)) return false
    await shell.openPath(file)
    return true
  })
  ipcMain.handle('log:detailed:get', () => !!readSettings().detailedLog)
  ipcMain.handle('log:detailed:set', (_e, on: boolean) => void writeSettings({ detailedLog: on }))
  // 外观：界面上选了深色 / 浅色，原生的滚动条、弹窗、右键菜单也跟着
  ipcMain.handle('theme:native', (_e, source: string) => {
    if (source === 'system' || source === 'light' || source === 'dark') nativeTheme.themeSource = source
  })
  ipcMain.handle('snap:list', (_e, id: string, path: string) => snapshots.listSnapshots(bookOf(id), path))
  ipcMain.handle('snap:read', (_e, id: string, path: string, snap: string) =>
    snapshots.readSnapshot(bookOf(id), path, snap),
  )
  ipcMain.handle('snap:milestone', (_e, id: string, path: string, label?: string) =>
    snapshots.saveSnapshot(bookOf(id), path, 'milestone', undefined, label),
  )
  ipcMain.handle(
    'snap:restore',
    (_e, id: string, path: string, snap: string) => void snapshots.restoreSnapshot(bookOf(id), path, snap),
  )
  ipcMain.handle('proposal:list', (_e, id: string, opts?: { path?: string; pending?: boolean; threadId?: string }) =>
    proposals.listProposals(bookOf(id), opts),
  )
  ipcMain.handle('proposal:review', (_e, id: string, pid: string) => proposals.reviewProposal(bookOf(id), pid))
  // 落盘只有这一个入口，而且只挂在界面的 IPC 上：agent 拿不到它
  ipcMain.handle(
    'proposal:apply',
    (e, id: string, pid: string, text: string, hash: string, outcome: ProposalOutcome) => {
      const retired = proposals.applyProposal(bookOf(id), pid, text, hash, outcome)
      notifyOthers(e.sender, { type: 'proposals', bookId: id })
      return retired
    },
  )
  ipcMain.handle('content:search', (_e, id: string, q: string, scope?: string) =>
    proposals.searchBook(bookOf(id), q, scope),
  )
  ipcMain.handle('proposal:replace', (_e, id: string, find: string, replace: string, paths: string[]) =>
    proposals.proposeReplace(bookOf(id), find, replace, paths),
  )
  ipcMain.handle('proposal:format', (_e, id: string, path: string) => proposals.proposeFormat(bookOf(id), path))
  ipcMain.handle('proposal:revert', (e, id: string, pid: string) => {
    proposals.revertProposal(bookOf(id), pid)
    notifyOthers(e.sender, { type: 'proposals', bookId: id })
  })
  ipcMain.handle('proposal:discard', (e, id: string, pid: string, reason?: string) => {
    proposals.discardProposal(bookOf(id), pid, reason)
    notifyOthers(e.sender, { type: 'proposals', bookId: id })
  })
  ipcMain.handle('content:patchFront', (_e, id: string, path: string, patch: Record<string, unknown>) =>
    content.patchFront(bookOf(id), path, patch),
  )
  ipcMain.handle('content:createVolume', (_e, id: string, title: string) => content.createVolume(bookOf(id), title))
  ipcMain.handle('content:createChapter', (_e, id: string, dir?: string, title?: string) =>
    content.createChapter(bookOf(id), dir, title),
  )
  ipcMain.handle('content:createOutline', (_e, id: string, num: number) => content.createOutline(bookOf(id), num))
  ipcMain.handle('content:createVolumeOutline', (_e, id: string, dir: string) =>
    content.createVolumeOutline(bookOf(id), dir),
  )
  ipcMain.handle('content:createEntry', (_e, id: string, kind: CodexKind, name: string, preset?: EntryPreset) =>
    content.createEntry(bookOf(id), kind, name, preset),
  )
  ipcMain.handle('content:rename', (_e, id: string, path: string, title: string) =>
    content.renameDoc(bookOf(id), path, title),
  )
  ipcMain.handle('content:renameVolume', (_e, id: string, dir: string, title: string) =>
    content.renameVolume(bookOf(id), dir, title),
  )
  ipcMain.handle('content:trash', (_e, id: string, path: string) => content.trashDoc(bookOf(id), path))
  ipcMain.handle('content:reorder', (_e, id: string, layout: { dir: string; chapters: string[] }[]) =>
    content.reorder(bookOf(id), layout),
  )
  ipcMain.handle('content:status', (_e, id: string, path: string, status: ChapterStatus) =>
    content.setChapterStatus(bookOf(id), path, status),
  )
  ipcMain.handle('books:list', () => library.listBooks())
  ipcMain.handle('books:create', (e, name: string) => {
    const book = content.migrateBook(library.createBook(name))
    migrated.add(book.id)
    return booksChanged(e.sender, book)
  })
  ipcMain.handle('books:rename', (e, id: string, name: string) => booksChanged(e.sender, library.renameBook(id, name)))
  // 删书之前给作者看一眼：写了几章、多少字，是不是正在生成
  ipcMain.handle('books:summary', (_e, id: string): BookSummary => {
    const chapters = content.allChapters(bookOf(id))
    return {
      chapters: chapters.length,
      written: chapters.filter((ch) => ch.chars > 0).length,
      chars: chapters.reduce((n, ch) => n + ch.chars, 0),
      running: isBookRunning(id),
    }
  })
  // 删书：整个书文件夹挪进系统废纸篓（不直接抹掉，清空废纸篓之前能放回）。
  // 输的书名对不上、这本书正在生成的不删：界面上按钮本来就是灰的，这里再拦一遍
  ipcMain.handle('books:delete', async (e, id: string, typed: string) => {
    const book = library.getBook(id)
    const block = deleteBookBlock(book.name, String(typed ?? ''), isBookRunning(id))
    if (block) throw new Error(block)
    await shell.trashItem(book.dir)
    migrated.delete(id)
    // 发起的那个窗口自己会刷新；别的窗口（拉出去的会话）靠这个
    notifyOthers(e.sender, { type: 'books' })
  })
  ipcMain.handle('books:reveal', (_e, id: string) => shell.openPath(library.getBook(id).dir).then(() => undefined))
  ipcMain.handle('threads:list', (_e, bookId: string) => library.listThreads(bookId))
  // 带上还在生成的那条回复：会话刚换了窗口，新窗口要从这里接着显示
  ipcMain.handle('threads:get', (_e, bookId: string, threadId: string) => {
    const thread = library.getThread(bookId, threadId)
    const live = thread && liveReply(bookId, threadId)
    return live ? { ...thread, live } : thread
  })
  ipcMain.handle('threads:rename', (_e, bookId: string, threadId: string, title: string) =>
    library.renameThread(bookId, threadId, title),
  )
  ipcMain.handle('threads:delete', (_e, bookId: string, threadId: string) => library.deleteThread(bookId, threadId))
  ipcMain.handle('chat:send', (_e, req: ChatRequest) => {
    // 不等它跑完：结果一块块走 chat:stream 推给所有窗口——中途把会话拉出来或收回去，新窗口照样接得上
    void runChat(req, bookOf(req.bookId), (ev) => sendAll('chat:stream', ev))
  })
  ipcMain.handle('chat:abort', (_e, requestId: string) => abortChat(requestId))
}

/** 书架变了（新建、改名、改设置、换封面）：告诉别的窗口重读，原样返回结果 */
function booksChanged<T>(sender: WebContents, result: T): T {
  notifyOthers(sender, { type: 'books' })
  return result
}

// 同一份数据只开一个。再点一次图标（Windows 上会真的再起一个进程）就把已经开着的窗口叫到前面，
// 不然两个进程同时读写同一批文件，设置和书稿会互相盖掉。
// 开发时跑的（npm run dev）和装好的程序用的是同一份数据，所以这两个也只能开一个。
// 锁是跟着数据目录走的，要放在上面设完 STUDIO_USER_DATA 之后；测试换了目录就各开各的。
if (!app.requestSingleInstanceLock()) {
  console.log(`${APP_NAME}已经开着了（用的是同一份数据），这一个不再启动`)
  app.quit()
} else {
  app.on('second-instance', () => {
    // Mac 上窗口全关了程序还在：没有窗口就新开一个
    if (BrowserWindow.getAllWindows().length === 0) createMainWindow()
    else focusMain()
  })

  app.whenReady().then(() => {
    installMenu()
    registerIpc()
    createMainWindow()
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createMainWindow()
    })
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })
}
