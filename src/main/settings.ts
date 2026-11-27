// 应用级设置（userData/settings.json）：书库位置、缩放比例这类跟书无关的东西。读写都合并，不互相覆盖。

import { app } from 'electron'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export interface AppSettings {
  libraryRoot?: string
  /** 整个窗口的缩放比例，1 = 100% */
  zoom?: number
  /** 会话拉成了独立窗口（下次打开照旧） */
  agentOut?: boolean
  /** 会话窗口上次的位置和大小 */
  agentBounds?: { x: number; y: number; width: number; height: number }
  /** 详细日志：把发给模型的完整内容也存下来（runlog.ts，很大，排查问题时开） */
  detailedLog?: boolean
}

const path = () => join(app.getPath('userData'), 'settings.json')

export function readSettings(): AppSettings {
  try {
    return existsSync(path()) ? (JSON.parse(readFileSync(path(), 'utf8')) as AppSettings) : {}
  } catch {
    return {}
  }
}

export function writeSettings(patch: Partial<AppSettings>): AppSettings {
  const next = { ...readSettings(), ...patch }
  const tmp = `${path()}.tmp`
  writeFileSync(tmp, JSON.stringify(next, null, 2))
  renameSync(tmp, path())
  return next
}
