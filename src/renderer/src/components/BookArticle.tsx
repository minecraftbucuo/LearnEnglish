import { useState, type ReactNode } from 'react'
import type { BookArticle as Article } from '@shared/books'
import { Md } from './Md'

export function BookArticle({ word, children }: { word: string; children?: ReactNode }): React.JSX.Element {
  const [articles, setArticles] = useState<Article[]>()
  const [open, setOpen] = useState(false)
  return <>
    {(!open || !articles?.length) && children}
    <details className="mt-2 text-left text-sm" onToggle={async (e) => {
      const expanded = e.currentTarget.open
      setOpen(expanded)
      if (!expanded) return
      try { setArticles(await window.api.bookArticle(word)) }
      catch { setArticles([]) }
    }}>
      <summary className="w-fit select-none text-xs leading-6 text-teal-300">{open ? '收起词书原文' : '查看词书原文'}</summary>
      {open && <div className="mt-2 select-text border-t border-zinc-800 pt-2 [overflow-wrap:anywhere]">
        {!articles ? '读取中…' : !articles.length ? <span className="text-xs text-zinc-500">本机没有可用的完整版原文。</span> :
          articles.map((item, i) => <section key={i} className="mb-3">
            {articles.length > 1 && <h3 className="exam-text mb-1 text-lg font-semibold">{item.word}</h3>}
            <Md>{item.content.replace(/^### /gm, '## ')}</Md>
          </section>)}
      </div>}
    </details>
  </>
}
