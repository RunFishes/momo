import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parse } from 'yaml'
import { APP_ID, APP_NAME, DATA_DIR, LIBRARY_PATH } from '../src/shared/brand'

// 名字和几个定死的位置在好几处各写了一遍，对不上会出事：
//   数据文件夹  代码把它钉在「应用数据/momo」；Windows 卸载程序删设置时删的得是同一个
//   书库        代码默认「文档/墨墨/novels」；卸载程序问「连书一起删吗」时删的得是同一个
//   appId       打包配置里的和代码告诉 Windows 的得是同一个，不然任务栏上会当成两个程序

const root = join(import.meta.dir, '..')
const read = (path: string) => readFileSync(join(root, path), 'utf8')
const pkg = JSON.parse(read('package.json')) as { name: string; productName: string }
const builder = parse(read('electron-builder.yml')) as {
  appId: string
  productName: string
  nsis: { shortcutName: string; oneClick: boolean; allowToChangeInstallationDirectory: boolean }
}
const nsh = read('build/installer.nsh')

test('给人看的名字各处一样', () => {
  expect(pkg.productName).toBe(APP_NAME)
  expect(builder.productName).toBe(APP_NAME)
  expect(builder.nsis.shortcutName).toBe(APP_NAME)
  expect(read('src/renderer/index.html')).toContain(`<title>${APP_NAME}</title>`)
})

test('appId：打包配置和代码里是同一个', () => {
  expect(builder.appId).toBe(APP_ID)
})

test('包名和数据文件夹同名（Windows 默认也装到这个名字的文件夹里）', () => {
  expect(pkg.name).toBe(DATA_DIR)
})

test('Windows 安装程序能选装到哪儿', () => {
  expect(builder.nsis.oneClick).toBe(false)
  expect(builder.nsis.allowToChangeInstallationDirectory).toBe(true)
})

test('卸载程序删的设置和书，跟代码用的是同一个地方', () => {
  expect(nsh).toContain(`RMDir /r "$APPDATA\\${DATA_DIR}"`)
  expect(nsh).toContain(`RMDir /r "$DOCUMENTS\\${LIBRARY_PATH.join('\\')}"`)
})

test('卸载程序：装新版时不问不删，没人回答时按不删算，默认按钮是「否」', () => {
  expect(nsh).toContain('${ifNot} ${isUpdated}')
  expect(nsh).toContain('/SD IDNO')
  expect(nsh).toContain('MB_DEFBUTTON2')
})
