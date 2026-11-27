// 界面按哪个系统的样子来：窗口标题栏、给红绿灯留的位置、快捷键怎么写。
//
// Mac 上藏掉系统标题栏，红绿灯摆进书架上方，快捷键写成 ⌘⇧J；
// Windows、Linux 用系统自己的标题栏，快捷键写成 Ctrl+Shift+J。
//
// STUDIO_PLATFORM 是测试用的：在 Mac 上也能看 Windows 的样子。它只管长相，
// 文件、菜单、钥匙串这些照真实的系统走（那些地方直接读 process.platform）。

export function uiPlatform(
  env: Record<string, string | undefined> = process.env,
  real: string = process.platform,
): string {
  return env.STUDIO_PLATFORM || real
}

/** Mac 的样子：没有系统标题栏，红绿灯在窗口里 */
export const macLook = (platform: string): boolean => platform === 'darwin'

/** 系统里那两样东西各叫什么：管文件的那个程序、放删掉的东西的地方 */
export function osWords(platform: string): { files: string; trash: string } {
  if (platform === 'darwin') return { files: '访达', trash: '废纸篓' }
  if (platform === 'win32') return { files: '资源管理器', trash: '回收站' }
  return { files: '文件管理器', trash: '回收站' }
}
