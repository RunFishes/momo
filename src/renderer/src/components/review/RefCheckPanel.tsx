import { RotateCcw } from 'lucide-react'
import type { Proposal, RefCheck } from '@shared/types'
import { Button } from '@/components/ui/button'
import { emitUi } from '@/hooks/useUiEvent'
import s from './ReviewView.module.less'

/** 写手的稿子：从路径取章号和章名（正文/第01卷/0003-章名.md → 3、章名） */
const chapterOf = (path: string) => {
  const m = /^正文\/[^/]+\/(\d{1,6})(?:-([^/]*))?\.md$/.exec(path)
  return m ? { num: Number(m[1]), title: m[2] } : null
}

/** 晋江《原创写作规范（2021）》：连续 25 字相同算抄袭（含标点） */
const JJWXC_RUN = 25

/** 给写手的交代：哪几句一字不差、用了哪些名字，换成自己的 */
function rewriteNotes(c: RefCheck): string {
  const lines = [
    ...c.overlaps.map((o) => `- 「${o.text}」（和《${o.ref}》第 ${o.chapter} 章一字不差）`),
    ...(c.chains ?? []).map((o) => `- 「${o.text}」（像是照着《${o.ref}》第 ${o.chapter} 章改了几个字）`),
    ...c.names.map((n) => `- 用了《${n.ref}》的名字：${n.names.join('、')}`),
  ]
  return `上一稿有几处照搬了参考书，这次重写别再出现，换成这本书自己的写法和名字，别的照章纲来：\n${lines.join('\n')}`
}

/** 审阅横幅下面：和资料库里参考书的对照（refs/check.ts 查的） */
export function RefCheckPanel({ bookId, proposal }: { bookId: string; proposal: Proposal }) {
  const c = proposal.refCheck
  const chains = c?.chains ?? []
  if (!c || (!c.overlaps.length && !chains.length && !c.names.length && !c.style.length)) return null
  const copied = c.overlaps.length > 0 || chains.length > 0 || c.names.length > 0
  const red = c.level === 'red'
  const chapter = chapterOf(proposal.path)
  // 写手交的整章稿（改写已有的章、或者新建的章）才能让写手重写
  const writerDraft = chapter !== null && (proposal.recompute?.type === 'body' || proposal.kind === 'new')
  const canRewrite = copied && proposal.status === 'pending' && writerDraft
  return (
    <div className={copied ? (red ? s.refCheck : s.refYellow) : s.refStyle}>
      {copied && (
        <div className={s.refLevel}>
          {red
            ? '超过红线：照搬参考书太多（一字不差 20 字以上、同一本书 3 处以上、或用了它 3 个以上的名字）。不能直接用，要改掉'
            : '和参考书有点像：看一眼这几处，不对就改掉'}
        </div>
      )}
      {c.overlaps.length > 0 && (
        <>
          <h4>和资料库里的参考书有 {c.overlaps.length} 处一字不差（去掉标点后连着 13 个字以上一样）：</h4>
          <ul>
            {c.overlaps.map((o, i) => (
              <li key={i}>
                「{o.text}」
                <small>
                  {o.chars} 字，《{o.ref}》第 {o.chapter} 章「{o.chapterTitle}」
                </small>
                {o.text.replace(/\s/g, '').length >= JJWXC_RUN && (
                  <span className={s.redline}>超过晋江的红线：连续 25 字相同</span>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
      {chains.length > 0 && (
        <>
          <h4>{chains.length} 处像是照着参考书改了几个字（几段一样的挨在一起，在原书里也挨着）：</h4>
          <ul>
            {chains.map((o, i) => (
              <li key={i}>
                「{o.text}」
                <small>
                  {o.chars} 字，《{o.ref}》第 {o.chapter} 章「{o.chapterTitle}」
                </small>
              </li>
            ))}
          </ul>
        </>
      )}
      {c.names.map((n) => (
        <h4 key={n.ref}>
          用了《{n.ref}》里的名字：{n.names.join('、')}
        </h4>
      ))}
      {c.style.map((st) => (
        <div key={st.ref} className={s.refStyleNotes}>
          <b>和文风参考《{st.ref}》比：</b>
          {st.notes.join('；')}
        </div>
      ))}
      {copied && (
        <div className={s.refActions}>
          <span>
            {canRewrite
              ? '可以在下面逐处手改，也可以让写手重写一稿、避开这几处（用了新稿，这条自动作废）：'
              : '可以在下面逐处手改，或者拒掉。'}
          </span>
          {canRewrite && (
            <Button
              size="sm"
              variant="outline"
              onClick={() =>
                emitUi({
                  type: 'delegate',
                  bookId,
                  task: {
                    role: 'writer',
                    chapter: chapter!.num,
                    notes: rewriteNotes(c),
                    ...(proposal.kind === 'new' && chapter!.title && { title: chapter!.title }),
                  },
                })
              }
            >
              <RotateCcw /> 让写手重写，避开这几处
            </Button>
          )}
        </div>
      )}
    </div>
  )
}
