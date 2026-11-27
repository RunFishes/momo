// 窗口：主窗口 + 可以拉出来的会话窗口。
// 会话窗口跟着主窗口走：主窗口换书、换文件，它跟着换；点里面的提议卡片，在主窗口打开审阅。
// 关会话窗口 = 收回主窗口右栏。关主窗口、退出程序时它顺带关掉，但记着「拉出来了」，下次一起打开。

import {
  app,
  BrowserWindow,
  screen,
  shell,
  type BrowserWindowConstructorOptions,
  type Rectangle,
  type WebContents,
} from 'electron'
import { join } from 'node:path'
import { APP_NAME } from '@shared/brand'
import { fileURLToPath } from 'node:url'
import type { UiEvent } from '@shared/types'
import { macLook, uiPlatform } from '@shared/platform'
import { readSettings, writeSettings } from './settings'
import { applyZoom } from './zoom'

const here = fileURLToPath(new URL('.', import.meta.url))
let main: BrowserWindow | null = null
let agent: BrowserWindow | null = null
let quitting = false
app.on('before-quit', () => {
  quitting = true
})
// 跟着主窗口一起关掉的会话窗口：不算收回
const closingWithMain = new WeakSet<BrowserWindow>()

const webPreferences = () => ({ preload: join(here, '../preload/index.cjs'), contextIsolation: true, sandbox: true })

// Mac 红绿灯摆哪：三颗按钮一共 54px 宽（14 × 3 + 间隔 6 × 2）、14px 高。
// x = 9 正好放在 72px 宽的书架正中，不压到右边的书名；y = 19 让按钮中线落在 26px，跟 52px 高的标题栏一行对齐。
// 系统默认位置（约 20～74px、中线 18px）比书架宽，会溢出到书名那边。
const TRAFFIC_LIGHTS = { x: 9, y: 19 }

// 窗口边框长什么样。Mac：藏掉系统标题栏，页面顶上那一条自己当标题栏（能拖），红绿灯摆进去。
// Windows、Linux：用系统自己的标题栏；菜单栏平时收着（按 Alt 出来），菜单里的快捷键照常能用。
const chrome = (): BrowserWindowConstructorOptions =>
  macLook(uiPlatform())
    ? { titleBarStyle: 'hiddenInset', trafficLightPosition: TRAFFIC_LIGHTS }
    : { autoHideMenuBar: true }

function load(w: BrowserWindow, view?: 'agent') {
  // 外链一律交给系统浏览器
  w.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url)
    return { action: 'deny' }
  })
  // 缩放比例每次页面加载完都要重新设（刷新窗口会被重置）
  w.webContents.on('did-finish-load', () => applyZoom(w))
  const dev = process.env.ELECTRON_RENDERER_URL
  if (dev) {
    const url = new URL(dev)
    if (view) url.searchParams.set('view', view)
    void w.loadURL(url.toString())
  } else void w.loadFile(join(here, '../renderer/index.html'), view ? { query: { view } } : undefined)
}

export function createMainWindow() {
  const w = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 860,
    minHeight: 560,
    title: APP_NAME,
    ...chrome(),
    webPreferences: webPreferences(),
  })
  main = w
  // 挂在 closed 上：页面自己关窗口时不发 close，只发 closed
  w.on('closed', () => {
    if (main === w) main = null
    if (!agent) return
    closingWithMain.add(agent)
    agent.close()
  })
  load(w)
  if (readSettings().agentOut) openAgentWindow()
  return w
}

/** 标题栏那一截至少有 100px 露在某块屏幕上，才算看得见 */
const visible = (r: Rectangle) =>
  screen
    .getAllDisplays()
    .some(
      ({ workArea: a }) =>
        Math.min(a.x + a.width, r.x + r.width) - Math.max(a.x, r.x) >= 100 &&
        r.y >= a.y - 10 &&
        r.y < a.y + a.height - 40,
    )

/** 放哪：上次的位置（还看得见的话）；不然贴在主窗口右边，屏幕右边放不下就叠在主窗口右侧 */
function agentBounds(): Partial<Rectangle> {
  const saved = readSettings().agentBounds
  if (saved && visible(saved)) return saved
  const width = 440
  if (!main) return { width, height: 760 }
  const b = main.getBounds()
  const area = screen.getDisplayMatching(b).workArea
  const beside = b.x + b.width + 8
  const x = beside + width <= area.x + area.width ? beside : area.x + area.width - width
  return { x, y: b.y, width, height: Math.min(b.height, area.height) }
}

export function openAgentWindow() {
  if (agent) return focusAgent()
  if (!main) createMainWindow()
  if (agent) return focusAgent() // 主窗口按设置已经把它开出来了
  const w = new BrowserWindow({
    ...agentBounds(),
    minWidth: 340,
    minHeight: 420,
    title: '会话',
    ...chrome(),
    webPreferences: webPreferences(),
  })
  agent = w
  writeSettings({ agentOut: true })
  // 位置边挪边记，关的时候存（closed 时窗口已经没了，读不到位置）
  let bounds = w.getNormalBounds()
  const track = () => {
    bounds = w.getNormalBounds()
  }
  w.on('moved', track)
  w.on('resized', track)
  w.on('closed', () => {
    if (agent === w) agent = null
    writeSettings({ agentBounds: bounds })
    if (quitting || closingWithMain.has(w)) return
    writeSettings({ agentOut: false })
    send(main, { type: 'agent-docked' })
  })
  load(w, 'agent')
  send(main, { type: 'agent-out' })
}

/** 收回：关掉会话窗口，主窗口收到 agent-docked 后自己把右栏打开 */
export const dockAgent = () => agent?.close()
export const toggleAgent = () => (agent ? dockAgent() : openAgentWindow())
export const isAgentOut = () => agent !== null

function bringUp(w: BrowserWindow | null) {
  if (!w) return
  if (w.isMinimized()) w.restore()
  w.show()
  w.focus()
}
export const focusAgent = () => bringUp(agent)
export const focusMain = () => bringUp(main)

function send(w: BrowserWindow | null, e: UiEvent) {
  if (w && !w.isDestroyed()) w.webContents.send('ui:event', e)
}
export const sendToMain = (e: UiEvent) => send(main, e)

/** 告诉别的窗口（发起的那个自己知道） */
export function notifyOthers(sender: WebContents | null, e: UiEvent) {
  for (const w of BrowserWindow.getAllWindows()) if (w.webContents !== sender) send(w, e)
}

/** 发给所有窗口（流式回复：哪个窗口挂着那段会话，哪个窗口认领） */
export function sendAll(channel: string, payload: unknown) {
  for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send(channel, payload)
}
