import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Book, ProviderConfig } from '@shared/types'
import { thinkingChoices } from '@shared/thinking'
import { Toaster } from '@/components/ui/sonner'
import { TooltipProvider } from '@/components/ui/tooltip'
import { BookRail } from '@/components/BookRail'
import { Chat } from '@/components/Chat'
import { NewBookDialog } from '@/components/NewBookDialog'
import { ProviderDialog } from '@/components/ProviderDialog'
import { ProviderListDialog } from '@/components/ProviderListDialog'
import { Workbench } from '@/components/layout/Workbench'
import { LeftPane } from '@/components/layout/LeftPane'
import { AgentElsewhere, AgentPane } from '@/components/layout/AgentPane'
import { BookTree } from '@/components/tree/BookTree'
import { useLibrary } from '@/hooks/useLibrary'
import { useTree } from '@/hooks/useTree'
import { useTabs } from '@/hooks/useTabs'
import { EditorArea } from '@/components/center/EditorArea'
import { QuickOpen } from '@/components/find/QuickOpen'
import { FindReplace } from '@/components/find/FindReplace'
import { PublishPanel } from '@/components/publish/PublishPanel'
import { BookInfoDialog } from '@/components/book/BookInfoDialog'
import { DeleteBookDialog } from '@/components/book/DeleteBookDialog'
import { ReferenceDialog } from '@/components/refs/ReferenceDialog'
import { useHotkeys } from '@/hooks/useHotkeys'
import { AskHost } from '@/components/AskHost'
import { docInfo } from '@/lib/tree'
import { flushAll, notifyDocChanged } from '@/editor/registry'
import { toast } from 'sonner'
import { useProviders } from '@/hooks/useProviders'
import { useChatActivity, useUiEvent } from '@/hooks/useUiEvent'
import mascot from '@/assets/mascot.jpg'
import s from './App.module.less'

export function App() {
  const { providers, presets, refresh, ref, setRef } = useProviders()
  // 当前模型那家能选的思考档（服务商设置里填的，没填按预设推）；输入框底下的「思考」列这些
  const thinkingLevels = useMemo(() => {
    const p = providers.find((x) => x.id === ref?.providerId)
    return p ? thinkingChoices(p, presets) : []
  }, [providers, presets, ref?.providerId])
  const lib = useLibrary()
  const [root, setRoot] = useState('')
  const [newBook, setNewBook] = useState(false)
  const [providerList, setProviderList] = useState(false)
  // undefined = 关着；null = 新建；对象 = 编辑这一家
  const [editing, setEditing] = useState<ProviderConfig | null | undefined>(undefined)

  useEffect(() => {
    void window.studio.libraryRoot().then(setRoot)
  }, [])

  const { tree, run, refresh: refreshTree } = useTree(lib.book?.id ?? null)
  const tabs = useTabs(lib.book?.id ?? null)

  // 打开一本书时，上次留下的标签里有文件已经不在了（app 没开着时在外面删了、挪了）：关掉，别挂着一个读不出来的标签。
  // 只在刚打开书时查一次：用着用着打不开的（比如文件马上就建好）交给编辑器自己重试
  const restored = useRef<string | null>(null)
  useEffect(() => {
    const id = lib.book?.id
    if (!id || restored.current === id) return
    restored.current = id
    for (const path of new Set([...tabs.tabs, ...(tabs.split ? [tabs.split] : [])]))
      void window.studio.readDoc(id, path).catch((e: unknown) => {
        if (String(e).includes('文件不存在')) tabs.drop(path)
      })
  }, [lib.book?.id, tabs])
  const [reviewing, setReviewing] = useState<{ id: string; path: string } | null>(null)
  const [proposalsTick, setProposalsTick] = useState(0)
  const [focusMode, setFocusMode] = useState(false)
  const [quickOpen, setQuickOpen] = useState(false)
  const [findOpen, setFindOpen] = useState(false)
  // 投稿面板：undefined 关着，null 从底部按钮打开，路径 = 从某章右键打开
  const [publishAt, setPublishAt] = useState<string | null | undefined>(undefined)
  const [bookInfo, setBookInfo] = useState(false)
  // 要删的那本书（书架上右键、书籍信息里点的）：弹确认框
  const [deleting, setDeleting] = useState<Book | null>(null)
  const [refsOpen, setRefsOpen] = useState(false)
  const [reloadTick, setReloadTick] = useState(0)
  useHotkeys(
    useMemo(
      () => ({
        'mod+p': () => setQuickOpen(true),
        'mod+shift+f': () => setFindOpen(true),
      }),
      [],
    ),
  )
  useEffect(() => setReviewing(null), [lib.book?.id])
  // 存盘后刷新树里的字数；连续打字时最多 3 秒刷一次
  const lastTreeRefresh = useRef(0)
  const onSaved = useCallback(() => {
    const now = Date.now()
    if (now - lastTreeRefresh.current < 3000) return
    lastTreeRefresh.current = now
    void refreshTree()
  }, [refreshTree])

  const { refreshThreads } = lib
  // 不管会话在哪个窗口：出了提议就刷新编辑区的提议横幅，一轮结束再刷新对话列表
  useChatActivity({
    onProposal: (card) => {
      setProposalsTick((n) => n + 1)
      // 自动模式替作者应用了：开着这个文件的编辑器重读（删掉的关掉标签页），导航刷新（新建的章节、设定卡马上出现）
      if (card.applied && lib.book) {
        if (card.kind === 'delete') tabs.drop(card.path)
        else notifyDocChanged(lib.book.id, card.path)
        void refreshTree()
      }
    },
    onTurnEnd: () => {
      void refreshThreads()
      setProposalsTick((n) => n + 1)
      // 记账员记完才记下这一版（记账标记）：一轮结束刷一次书架，重新记账以后「改过」的小标签马上消失
      void refreshTree()
    },
  })

  const openProposal = (id: string, path: string) => {
    // 新建文件的提议：文件还不存在，只在审阅里看
    tabs.open(path)
    setReviewing({ id, path })
  }

  // 会话拉成独立窗口：右栏换成一张条子；那边跟着这边的书和文件走，那边点提议卡片在这边审阅
  const [agentOut, setAgentOut] = useState(false)
  useEffect(() => {
    void window.studio.agentOut().then(setAgentOut)
  }, [])
  const focusNow = { bookId: lib.book?.id ?? null, path: tabs.active ?? null }
  const sendFocus = () => window.studio.broadcast({ type: 'focus', ...focusNow })
  useEffect(sendFocus, [focusNow.bookId, focusNow.path]) // eslint-disable-line react-hooks/exhaustive-deps
  useUiEvent((e) => {
    switch (e.type) {
      case 'agent-ready':
        return sendFocus()
      case 'agent-out':
        return setAgentOut(true)
      case 'agent-docked':
        // 那边可能换过对话、开过新的：先按盘上的重新打开，再把右栏放出来，免得先闪一下旧对话
        void lib.reopen().then(() => setAgentOut(false))
        return
      case 'open-proposal':
        if (e.bookId === lib.book?.id) openProposal(e.id, e.path)
        else toast.error('这条提议不是当前这本书的')
        return
      // 撤销了一条自动应用的提议（可能是在会话独立窗口里点的）：编辑器重读、导航刷新、横幅刷新
      case 'doc-changed':
        if (e.bookId !== lib.book?.id) return
        notifyDocChanged(e.bookId, e.path)
        setProposalsTick((n) => n + 1)
        void refreshTree()
        return
      // 删除提议应用了（可能是在会话独立窗口里点的「全部删掉」）：关掉它的标签页和还开着的审阅
      case 'doc-removed':
        if (e.bookId !== lib.book?.id) return
        tabs.drop(e.path)
        if (reviewing?.path === e.path) setReviewing(null)
        setProposalsTick((n) => n + 1)
        void refreshTree()
        return
      case 'books':
        void lib.refreshBooks()
        return
      case 'proposals':
        if (e.bookId === lib.book?.id) setProposalsTick((n) => n + 1)
        return
    }
  })
  /** 刷新：先把没存的存掉，再把书架、导航树、对话列表、服务商、开着的文件全按盘上的重新读 */
  const refreshAll = async () => {
    await flushAll()
    await Promise.all([lib.refreshBooks(), refreshTree(), refreshThreads(), refresh()])
    setProposalsTick((n) => n + 1)
    setReloadTick((n) => n + 1)
    toast.success('已刷新', { description: '按书文件夹里的文件重新读了一遍' })
  }

  const addProvider = () => {
    setProviderList(false)
    setEditing(null)
  }

  const center = lib.book ? (
    <EditorArea
      book={lib.book}
      tree={tree}
      tabs={tabs}
      run={run}
      onSaved={onSaved}
      reviewing={reviewing}
      onReview={(r) => {
        setReviewing(r)
        if (!r) {
          setProposalsTick((n) => n + 1)
          void refreshTree()
        }
      }}
      proposalsTick={proposalsTick}
      focusMode={focusMode}
      reloadTick={reloadTick}
    />
  ) : (
    <div className={s.center}>
      <div className={`${s.centerHead} drag`} />
      <div className={s.blank}>
        {/* 看板娘：图是 npm run icon 从图标底图缩出来的 */}
        <img className={s.mascot} src={mascot} alt="" draggable={false} />
        <h2>你的想法，我来用笔实现！</h2>
        <button className={s.blankBtn} onClick={() => setNewBook(true)}>
          新建一本书
        </button>
      </div>
    </div>
  )

  const right = agentOut ? (
    <AgentElsewhere onFocus={() => void window.studio.focusAgent()} onDock={() => void window.studio.dockAgent()} />
  ) : (
    <AgentPane
      threads={lib.threads}
      threadId={lib.threadId}
      onSelect={lib.selectThread}
      onNew={() => lib.selectThread(null)}
      onRename={(id, title) => void lib.renameThread(id, title)}
      onDelete={(id) => void lib.deleteThread(id)}
      onPopOut={() => void window.studio.popAgent()}
    >
      {lib.book ? (
        <Chat
          // 只有用户主动切换时才重新挂载；新对话发出第一句拿到 id 时不打断正在流的回复
          key={`${lib.book.id}:${lib.session}`}
          bookId={lib.book.id}
          threadId={lib.threadId}
          modelRef={ref}
          providers={providers}
          onModelChange={setRef}
          thinkingLevels={thinkingLevels}
          focus={tabs.active}
          onNeedProvider={addProvider}
          onThreadStarted={(id) => {
            lib.adoptThread(id)
            void refreshThreads()
          }}
          proposalsTick={proposalsTick}
          onOpenProposal={openProposal}
        />
      ) : null}
    </AgentPane>
  )

  return (
    <TooltipProvider>
      <Workbench
        rail={
          <BookRail
            books={lib.books}
            current={lib.book?.id ?? null}
            onSelect={lib.selectBook}
            onCreate={() => setNewBook(true)}
            onDelete={setDeleting}
          />
        }
        left={
          <LeftPane
            book={lib.book}
            providers={providers}
            onReveal={() => lib.book && void window.studio.revealBook(lib.book.id)}
            onManageProviders={() => setProviderList(true)}
            onPublish={() => setPublishAt(tabs.active?.startsWith('正文/') ? tabs.active : null)}
            onOpenRefs={() => setRefsOpen(true)}
            onEditBook={() => setBookInfo(true)}
            onRefresh={refreshAll}
          >
            {lib.book && tree && (
              <BookTree
                bookId={lib.book.id}
                tree={tree}
                activePath={tabs.active}
                maxChars={lib.book.chapterWords?.max}
                onOpen={tabs.open}
                onMoved={tabs.move}
                onTrashed={tabs.drop}
                onPublish={(p) => setPublishAt(p)}
                run={run}
              />
            )}
          </LeftPane>
        }
        center={center}
        right={right}
        onFocusChange={setFocusMode}
        agentOut={agentOut}
      />
      <QuickOpen
        open={quickOpen}
        tree={tree}
        onClose={() => setQuickOpen(false)}
        onOpen={(p, split) => tabs.open(p, split)}
      />
      {lib.book && (
        <BookInfoDialog
          open={bookInfo}
          book={lib.book}
          onClose={() => setBookInfo(false)}
          onChanged={() => void lib.refreshBooks()}
          onDelete={() => {
            setBookInfo(false)
            setDeleting(lib.book)
          }}
        />
      )}
      <DeleteBookDialog
        book={deleting}
        onClose={() => setDeleting(null)}
        onBeforeDelete={flushAll}
        onDeleted={(id) => void lib.dropBook(id)}
      />
      {lib.book && (
        <PublishPanel
          open={publishAt !== undefined}
          book={lib.book}
          tree={tree}
          startPath={publishAt}
          onClose={() => setPublishAt(undefined)}
          onOpen={(p) => tabs.open(p)}
          onChanged={() => {
            void lib.refreshBooks()
            void refreshTree()
          }}
        />
      )}
      {lib.book && (
        <FindReplace
          open={findOpen}
          bookId={lib.book.id}
          titleOf={(p) => docInfo(tree, p).title}
          onClose={() => setFindOpen(false)}
          onOpen={(p) => tabs.open(p)}
          onProposed={(items) => {
            setProposalsTick((n) => n + 1)
            const [first] = items
            if (first) {
              tabs.open(first[0])
              setReviewing({ id: first[1], path: first[0] })
            }
          }}
        />
      )}
      <ReferenceDialog
        open={refsOpen}
        book={lib.book}
        modelRef={ref}
        onClose={() => setRefsOpen(false)}
        onBookChanged={() => void lib.refreshBooks()}
      />
      <NewBookDialog open={newBook} root={root} onClose={() => setNewBook(false)} onCreate={lib.createBook} />
      <ProviderListDialog
        open={providerList}
        providers={providers}
        onClose={() => setProviderList(false)}
        onAdd={addProvider}
        onEdit={(p) => {
          setProviderList(false)
          setEditing(p)
        }}
      />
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
