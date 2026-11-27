// 软件叫什么，以及几处跟名字连着、定下来就别再动的东西。
//
// 给人看的名字是「墨墨」；文件夹、安装包这些用英文的 momo（传来传去不会变乱码）。
// 这里的几样在别处还各写了一遍（package.json、electron-builder.yml、build/installer.nsh），
// 两边对不上会出事，tests/brand.test.ts 看着。

/** 给人看的名字：窗口标题、提示 */
export const APP_NAME = '墨墨'

/**
 * 存设置和 key 的数据文件夹叫什么（在系统的应用数据目录下面：
 * Mac 是 ~/Library/Application Support/momo，Windows 是 %APPDATA%\momo）。
 * 改它等于换了一个数据文件夹，已经在用的人的设置和 key 就找不到了。
 */
export const DATA_DIR = 'momo'

/** Windows 上系统认「这是哪个程序」用的 id，和 electron-builder.yml 的 appId 是同一个 */
export const APP_ID = 'com.momowriter.desktop'

/**
 * 书库默认放在系统「文档」文件夹下面的哪儿：文档/墨墨/novels。
 * 不放安装文件夹里：Windows 上装新版、卸载都会把安装文件夹整个删掉，Mac 上程序是一个 .app 包，里面不能存东西。
 */
export const LIBRARY_PATH = ['墨墨', 'novels'] as const
