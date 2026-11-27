import { useEffect, useMemo, useState } from 'react'
import type { ProviderConfig } from '@shared/types'
import { thinkingChoices } from '@shared/thinking'
import { Toaster } from '@/components/ui/sonner'
import { TooltipProvider } from '@/components/ui/tooltip'
import { Chat } from '@/components/Chat'
import { ProviderDialog } from '@/components/ProviderDialog'
import { AskHost } from '@/components/AskHost'
import { AgentEmpty, AgentPane } from '@/components/layout/AgentPane'
import { useLibrary } from '@/hooks/useLibrary'
import { useProviders } from '@/hooks/useProviders'
import { useHotkeys } from '@/hooks/useHotkeys'
import { useChatActivity, useUiEvent } from '@/hooks/useUiEvent'

const dock = () => void window.studio.dockAgent()
const hotkeys = { 'mod+w': dock }

/**
 * 拉出来的会话窗口。书跟着主窗口走（主窗口换书，这边跟着换）；
 * 主窗口当前打开的文件照样自动带进上下文；点提议卡片，在主窗口打开审阅。
 * 关掉这个窗口（或 ⌘W、⌘⇧J、右上角按钮）= 收回主窗口右栏。
 */
export function AgentWindow() {
  const { providers, presets, refresh, ref, setRef } = useProviders()
  // 当前模型那家能选的思考档（服务商设置里填的，没填按预设推）；输入框底下的「思考」列这些
  const thinkingLevels = useMemo(() => {
    const p = providers.find((x) => x.id === ref?.providerId)
    return p ? thinkingChoices(p, presets) : []
  }, [providers, presets, ref?.providerId])
  const lib = useLibrary()
  // 主窗口此刻的书和文件
  const [focus, setFocus] = useState<{ bookId: string | null; path: string | null }>({ bookId: null, path: null })
  const [proposalsTick, setProposalsTick] = useState(0)
  // undefined = 关着；null = 新建一家服务商
  const [editing, setEditing] = useState<ProviderConfig | null | undefined>(undefined)

  // 一打开就问主窗口要一次当前的书和文件（刷新这个窗口也一样）
  useEffect(() => window.studio.broadcast({ type: 'agent-ready' }), [])

  useUiEvent((e) => {
    switch (e.type) {
      case 'focus':
        setFocus({ bookId: e.bookId, path: e.path })
        if (e.bookId && e.bookId !== lib.book?.id) {
          if (!lib.books.some((b) => b.id === e.bookId)) void lib.refreshBooks()
          lib.selectBook(e.bookId)
        }
        return
      case 'books':
        void lib.refreshBooks()
        return
      case 'proposals':
        // 主窗口审阅完：卡片上的「待审 / 收几拒几」重读
        if (e.bookId === lib.book?.id) setProposalsTick((n) => n + 1)
        return
    }
  })
  useChatActivity({
    onTurnEnd: () => {
      void lib.refreshThreads()
      setProposalsTick((n) => n + 1)
    },
  })

  useHotkeys(hotkeys)

  useEffect(() => {
    document.title = lib.book ? `${lib.book.name} · 会话` : '会话'
  }, [lib.book])

  return (
    <TooltipProvider>
      <AgentPane
        threads={lib.threads}
        threadId={lib.threadId}
        onSelect={lib.selectThread}
        onNew={() => lib.selectThread(null)}
        onRename={(id, title) => void lib.renameThread(id, title)}
        onDelete={(id) => void lib.deleteThread(id)}
        onDock={dock}
        bookName={lib.book?.name}
      >
        {lib.book ? (
          <Chat
            key={`${lib.book.id}:${lib.session}`}
            bookId={lib.book.id}
            threadId={lib.threadId}
            modelRef={ref}
            providers={providers}
            onModelChange={setRef}
            thinkingLevels={thinkingLevels}
            focus={focus.bookId === lib.book.id ? focus.path : null}
            onNeedProvider={() => setEditing(null)}
            onThreadStarted={(id) => {
              lib.adoptThread(id)
              void lib.refreshThreads()
            }}
            proposalsTick={proposalsTick}
            onOpenProposal={(id, path) =>
              lib.book && void window.studio.openProposalInMain({ bookId: lib.book.id, id, path })
            }
          />
        ) : (
          <AgentEmpty>先在主窗口建一本书</AgentEmpty>
        )}
      </AgentPane>
      <ProviderDialog
        open={editing !== undefined}
        provider={editing ?? null}
        onClose={() => setEditing(undefined)}
        onSaved={async (p) => {
          await refresh()
          if (!ref) {
            const m = p.models.find((x) => x.enabled)
            if (m) setRef({ providerId: p.id, model: m.id })
          }
        }}
        onDeleted={() => void refresh()}
      />
      <AskHost />
      <Toaster position="top-center" richColors />
    </TooltipProvider>
  )
}
