// 整个窗口缩放：⌘= 放大、⌘- 缩小、⌘0 恢复，状态栏也能点。比例存进设置，所有窗口一起变，下次打开照旧。

import { BrowserWindow } from 'electron'
import { readSettings, writeSettings } from './settings'

/** 跟浏览器一样的档位 */
const STEPS = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2]

export const currentZoom = () => {
  const z = readSettings().zoom
  return typeof z === 'number' && z >= STEPS[0] && z <= STEPS.at(-1)! ? z : 1
}

export function applyZoom(win: BrowserWindow) {
  win.webContents.setZoomFactor(currentZoom())
}

export function setZoom(factor: number): number {
  const z = Math.min(STEPS.at(-1)!, Math.max(STEPS[0], Math.round(factor * 100) / 100))
  writeSettings({ zoom: z })
  for (const w of BrowserWindow.getAllWindows()) {
    w.webContents.setZoomFactor(z)
    w.webContents.send('zoom:changed', z)
  }
  return z
}

/** 往大或往小走一档 */
export function stepZoom(dir: 1 | -1): number {
  const z = currentZoom()
  const next =
    dir > 0
      ? (STEPS.find((s) => s > z + 0.001) ?? STEPS.at(-1)!)
      : ([...STEPS].reverse().find((s) => s < z - 0.001) ?? STEPS[0])
  return setZoom(next)
}
