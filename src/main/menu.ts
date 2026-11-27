// 应用菜单。换掉 Electron 默认菜单是为了接管缩放快捷键；编辑菜单（撤销、复制、粘贴…）必须保留，
// 不然 Mac 上编辑器里 ⌘C/⌘V 会失灵。

import { Menu, type MenuItemConstructorOptions } from 'electron'
import { setZoom, stepZoom } from './zoom'
import { toggleAgent } from './windows'

export function installMenu() {
  const isMac = process.platform === 'darwin'
  const template: MenuItemConstructorOptions[] = [
    ...(isMac ? [{ role: 'appMenu' as const }] : []),
    { role: 'editMenu' },
    {
      label: '视图',
      submenu: [
        { label: '放大', accelerator: 'CmdOrCtrl+=', click: () => stepZoom(1) },
        // ⌘+（带 Shift）也算放大，菜单里不重复显示
        {
          label: '放大',
          accelerator: 'CmdOrCtrl+Plus',
          visible: false,
          acceleratorWorksWhenHidden: true,
          click: () => stepZoom(1),
        },
        { label: '缩小', accelerator: 'CmdOrCtrl+-', click: () => stepZoom(-1) },
        { label: '实际大小', accelerator: 'CmdOrCtrl+0', click: () => setZoom(1) },
        { type: 'separator' },
        { label: '会话拉出 / 收回', accelerator: 'CmdOrCtrl+Shift+J', click: () => toggleAgent() },
        { type: 'separator' },
        { role: 'reload', label: '重新载入窗口' },
        { role: 'toggleDevTools', label: '开发者工具' },
        { type: 'separator' },
        { role: 'togglefullscreen', label: '全屏' },
      ],
    },
    { role: 'windowMenu' },
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}
