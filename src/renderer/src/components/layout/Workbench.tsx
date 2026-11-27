import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useDefaultLayout, type PanelImperativeHandle } from 'react-resizable-panels'
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@/components/ui/resizable'
import { useHotkeys } from '@/hooks/useHotkeys'
import { cn } from '@/lib/utils'
import s from './Workbench.module.less'

interface Props {
  rail: ReactNode
  left: ReactNode
  center: ReactNode
  right: ReactNode
  /** 专注模式开关变化（编辑器据此淡化别的段落、打字机滚动） */
  onFocusChange?(on: boolean): void
  /** 会话拉成了独立窗口：拉出去时收起右栏，收回来时展开 */
  agentOut?: boolean
}

const storage = {
  getItem: (k: string) => {
    try {
      return localStorage.getItem(k)
    } catch {
      return null
    }
  },
  setItem: (k: string, v: string) => {
    try {
      localStorage.setItem(k, v)
    } catch {
      /* 存不了就算了 */
    }
  },
}

/**
 * 三栏工作台：书架（固定）｜书内导航（可折叠）｜编辑区｜agent 会话（可折叠、可拖宽）。
 * ⌘\ 折叠导航，⌘J 折叠会话，⌘. 专注模式（两侧都收起，再按恢复）。宽度和折叠状态自动记住。
 */
export function Workbench({ rail, left, center, right, onFocusChange, agentOut = false }: Props) {
  const leftRef = useRef<PanelImperativeHandle | null>(null)
  const rightRef = useRef<PanelImperativeHandle | null>(null)
  const [focus, setFocus] = useState(false)
  // 进专注前两侧是不是开着，退出时照原样恢复
  const before = useRef({ left: true, right: true })
  const layout = useDefaultLayout({ id: 'studio.workbench', storage, panelIds: ['left', 'center', 'right'] })

  // 只在拉出、收回的那一下动右栏，平时 ⌘J 照常
  const wasOut = useRef(agentOut)
  useEffect(() => {
    if (wasOut.current === agentOut) return
    wasOut.current = agentOut
    if (agentOut) rightRef.current?.collapse()
    else rightRef.current?.expand()
  }, [agentOut])

  const toggle = (ref: React.RefObject<PanelImperativeHandle | null>) => {
    const p = ref.current
    if (!p) return
    if (p.isCollapsed()) p.expand()
    else p.collapse()
  }

  const toggleFocus = useCallback(() => {
    const l = leftRef.current
    const r = rightRef.current
    if (!l || !r) return
    if (!focus) {
      before.current = { left: !l.isCollapsed(), right: !r.isCollapsed() }
      l.collapse()
      r.collapse()
    } else {
      if (before.current.left) l.expand()
      if (before.current.right) r.expand()
    }
    setFocus(!focus)
    onFocusChange?.(!focus)
  }, [focus, onFocusChange])

  useHotkeys(
    useMemo(
      () => ({
        'mod+\\': () => toggle(leftRef),
        'mod+j': () => toggle(rightRef),
        'mod+.': toggleFocus,
      }),
      [toggleFocus],
    ),
  )

  return (
    <div className={cn(s.shell, focus && s.focus)}>
      {rail}
      <ResizablePanelGroup
        id="studio.workbench"
        orientation="horizontal"
        className={s.panes}
        defaultLayout={layout.defaultLayout}
        onLayoutChanged={layout.onLayoutChanged}
      >
        <ResizablePanel
          id="left"
          panelRef={leftRef}
          collapsible
          collapsedSize={0}
          minSize="200px"
          maxSize="40%"
          defaultSize="20%"
        >
          <div className={s.pane}>{left}</div>
        </ResizablePanel>
        <ResizableHandle />
        <ResizablePanel id="center" minSize="30%">
          <div className={s.pane}>{center}</div>
        </ResizablePanel>
        <ResizableHandle />
        <ResizablePanel
          id="right"
          panelRef={rightRef}
          collapsible
          collapsedSize={0}
          minSize="300px"
          maxSize="55%"
          defaultSize="30%"
        >
          <div className={s.pane}>{right}</div>
        </ResizablePanel>
      </ResizablePanelGroup>
    </div>
  )
}
