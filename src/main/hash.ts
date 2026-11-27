// 文本的短 hash：提议记下原文是哪一版（proposals.ts）、记账记下记的是哪一版正文（agent/ledger.ts）、
// 书架看哪章记账以后改过（content.ts）都用它。单放一个文件：content.ts 用它就不用 import proposals.ts（那边 import 了 content）。

import { createHash } from 'node:crypto'

export const hashText = (t: string) => createHash('sha1').update(t).digest('hex').slice(0, 16)
