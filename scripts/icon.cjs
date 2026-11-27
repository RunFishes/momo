// 做应用图标：npm run icon
//
// 图标的底图是 build/icon-art.png：一张铺满的方图。现在是看板娘：穿深蓝猫耳卫衣、举着笔的女孩，
// 蓝粉配色的平涂画法，帽子上别着一方朱红（接的是最早那版图标右下角的朱印）。
// 这个脚本把底图套进各系统的图标形状，出两张 1024×1024 的 PNG，打包时 electron-builder 自己转成 .icns / .ico：
//   build/icon.png      Mac 用。照苹果的规矩四周留边（方块 824，带一点投影）
//   build/icon-win.png  Windows 用。Windows 的图标不留边，方块铺到 944
// 另外出一张界面里用的看板娘（还没有书时空白页上那张）：
//   src/renderer/src/assets/mascot.jpg  底图原样缩到 512×512，不切圆角（圆角界面自己切）
// 想换图标：换掉 build/icon-art.png 再跑一遍。底图要方的、至少 1024×1024，
// 要紧的东西别放四个角上（会被圆角切掉）。

const { app, BrowserWindow, nativeImage } = require('electron')
const { existsSync, mkdirSync, mkdtempSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { dirname, join } = require('node:path')
const { pathToFileURL } = require('node:url')

const SIZE = 1024
const BUILD = join(__dirname, '..', 'build')
const ART = join(BUILD, 'icon-art.png')
const MASCOT = join(__dirname, '..', 'src', 'renderer', 'src', 'assets', 'mascot.jpg')
const MASCOT_SIZE = 512

function page({ plate, radius, shadow }) {
  const o = (SIZE - plate) / 2 // 方块离画布边多远
  const k = plate / 824 // 投影跟着方块放大缩小
  const drop = shadow ? `box-shadow:0 ${10 * k}px ${28 * k}px rgba(0,0,0,.28);` : ''
  return `<html><body style="margin:0;background:transparent;overflow:hidden">
<img src="${pathToFileURL(ART).href}" style="position:absolute;left:${o}px;top:${o}px;width:${plate}px;height:${plate}px;object-fit:cover;border-radius:${radius}px;${drop}">
</body></html>`
}

const VARIANTS = [
  { file: 'icon.png', plate: 824, radius: 185, shadow: true },
  { file: 'icon-win.png', plate: 944, radius: 208, shadow: false },
]

const tmp = mkdtempSync(join(tmpdir(), 'studio-icon-'))
app.setPath('userData', tmp)
app.dock?.hide()
// 画完一张关掉窗口时别跟着退出，还有下一张
app.on('window-all-closed', () => {})

async function render(v) {
  const win = new BrowserWindow({
    width: SIZE,
    height: SIZE,
    show: false,
    frame: false,
    transparent: true,
    useContentSize: true,
    enableLargerThanScreen: true,
    webPreferences: { offscreen: true },
  })
  // 写成文件再打开：一长串 data: 地址第二回会加载失败
  const file = join(tmp, `${v.file}.html`)
  writeFileSync(file, page(v))
  await win.loadFile(file)
  // 等底图解出来再截，不然截到的是空的
  await win.webContents.executeJavaScript(
    'document.images[0].decode().then(() => new Promise((r) => setTimeout(r, 200)))',
  )
  const shot = await win.webContents.capturePage({ x: 0, y: 0, width: SIZE, height: SIZE })
  // 高分屏上截出来是 2 倍的，缩回 1024
  const png = shot.resize({ width: SIZE, height: SIZE, quality: 'best' }).toPNG()
  const out = join(BUILD, v.file)
  writeFileSync(out, png)
  console.log(out, png.length)
  win.destroy()
}

// 界面里用的那张：底图不方的话取中间那一块（和图标的取法一样），缩小存成 JPEG
function mascot() {
  const art = nativeImage.createFromPath(ART)
  const { width, height } = art.getSize()
  const side = Math.min(width, height)
  const square = art.crop({
    x: Math.round((width - side) / 2),
    y: Math.round((height - side) / 2),
    width: side,
    height: side,
  })
  const jpg = square.resize({ width: MASCOT_SIZE, height: MASCOT_SIZE, quality: 'best' }).toJPEG(90)
  mkdirSync(dirname(MASCOT), { recursive: true })
  writeFileSync(MASCOT, jpg)
  console.log(MASCOT, jpg.length)
}

app
  .whenReady()
  .then(async () => {
    if (!existsSync(ART)) throw new Error(`没找到底图 ${ART}`)
    for (const v of VARIANTS) await render(v)
    mascot()
    app.quit()
  })
  .catch((e) => {
    console.error(e)
    app.exit(1)
  })
