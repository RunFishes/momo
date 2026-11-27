// 界面按哪个系统的样子来。主进程定（shared/platform.ts），preload 带过来。
import { macLook, osWords } from '@shared/platform'
import { keyHint } from '@shared/keys'

// 没重启的旧窗口里 preload 还没有这一项：按浏览器报的认
const fallback = () => (navigator.platform.toLowerCase().includes('mac') ? 'darwin' : 'win32')

export const platform: string = window.studio?.platform ?? fallback()

/** Mac 的样子：没有系统标题栏、快捷键写成 ⌘；不是的话标题栏归系统管、快捷键写成 Ctrl */
export const isMac = macLook(platform)

// 样式里用：:root[data-titlebar='system'] 时不给红绿灯留位置、页面顶上那条也不当拖动区（见 theme.less）
if (!isMac) document.documentElement.dataset.titlebar = 'system'

/** 一组快捷键写给人看：keys('mod+shift+j') → Mac「⌘⇧J」、Windows「Ctrl+Shift+J」 */
export const keys = (combo: string): string => keyHint(combo, isMac)

/** 系统里的叫法：words.files 是访达 / 资源管理器，words.trash 是废纸篓 / 回收站 */
export const words = osWords(platform)
