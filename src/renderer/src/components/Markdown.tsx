import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import s from './Markdown.module.less'

export function Markdown({ text }: { text: string }) {
  return (
    <div className={s.md}>
      <ReactMarkdown remarkPlugins={[remarkGfm]}>{text}</ReactMarkdown>
    </div>
  )
}
