import type { ReactNode } from 'react'
import { useState } from 'react'
import { BookMarked, FolderOpen, Palette, RefreshCw, Send, Settings2 } from 'lucide-react'
import type { Book, ProviderConfig } from '@shared/types'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { THEMES, useTheme, type ThemeChoice } from '@/lib/theme'
import s from './LeftPane.module.less'
import { words } from '@/lib/platform'

interface Props {
  book: Book | null
  providers: ProviderConfig[]
  onReveal(): void
  onManageProviders(): void
  onPublish(): void
  /** 资料库：参考书 */
  onOpenRefs(): void
  /** 点书名：书籍信息（封面、简介） */
  onEditBook(): void
  /** 重新读书里的文件（在 Finder 或别的编辑器里改过之后用） */
  onRefresh(): Promise<void>
  children?: ReactNode
}

/** 书内导航栏：书名头 + 导航树（第 2 块填）+ 底部设置入口 */
export function LeftPane({
  book,
  providers,
  onReveal,
  onManageProviders,
  onPublish,
  onOpenRefs,
  onEditBook,
  onRefresh,
  children,
}: Props) {
  const [spinning, setSpinning] = useState(false)
  const [theme, setTheme] = useTheme()
  const ready = providers.filter((p) => (p.hasKey || p.kind === 'local') && p.models.some((m) => m.enabled)).length
  return (
    <div className={s.pane}>
      <div className={`${s.head} drag`}>
        {book ? (
          <button className={s.bookName} onClick={onEditBook} title="书籍信息：封面、简介、标签">
            {book.name}
          </button>
        ) : (
          <span className={s.bookName}>还没有书</span>
        )}
        {book && (
          <Button
            variant="ghost"
            size="icon"
            className="size-7"
            disabled={spinning}
            title={`刷新：重新读取书里的文件（在${words.files}或别的编辑器里改过之后用）`}
            onClick={async () => {
              setSpinning(true)
              try {
                await onRefresh()
              } finally {
                setSpinning(false)
              }
            }}
          >
            <RefreshCw className={spinning ? 'animate-spin' : undefined} />
          </Button>
        )}
        {book && (
          <Button
            variant="ghost"
            size="icon"
            className="size-7"
            onClick={onReveal}
            title={`在${words.files}中打开书文件夹`}
          >
            <FolderOpen />
          </Button>
        )}
      </div>
      <div className={s.body}>{children}</div>
      <div className={s.foot}>
        {book && (
          <button className={s.footBtn} onClick={onPublish} title="按平台复制、导出、发布前检查">
            <Send /> 投稿
          </button>
        )}
        <button
          className={s.footBtn}
          onClick={onOpenRefs}
          title="资料库：导进别人的小说，蒸馏文风、结构、设定，只学手法不搬内容"
        >
          <BookMarked /> 资料库
        </button>
        <button className={s.footBtn} onClick={onManageProviders}>
          <Settings2 /> 模型服务商
          <span className={s.badge}>{ready ? `${ready} 家可用` : '未配置'}</span>
        </button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button className={s.footBtn} title="外观：跟随系统、浅色、深色、纸张">
              <Palette /> 外观
              <span className={s.badge}>{THEMES.find((t) => t.id === theme)?.name}</span>
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent side="top" align="start" className="w-72">
            <DropdownMenuLabel>外观</DropdownMenuLabel>
            <DropdownMenuRadioGroup value={theme} onValueChange={(v) => setTheme(v as ThemeChoice)}>
              {THEMES.map((t) => (
                <DropdownMenuRadioItem key={t.id} value={t.id}>
                  <span>{t.name}</span>
                  {t.hint && <span className={s.hint}>{t.hint}</span>}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  )
}
