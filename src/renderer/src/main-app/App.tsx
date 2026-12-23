import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Dialog } from '@base-ui/react/dialog'
import { BookOpenCheck, BookMarked, Library, ChartNoAxesColumn, Settings2, Info, Moon, Sun, type LucideIcon } from 'lucide-react'
import { chooseTheme, useTheme } from '../motion'
import iconUrl from '../assets/icon.png'
import type { ReviewWordStatus } from '@shared/types'
import { LibraryPage } from './pages/LibraryPage'
import { BooksPage } from './pages/BooksPage'
import { QuickLookup } from './QuickLookup'
import { ReviewPage } from './pages/ReviewPage'
import { StatsPage } from './pages/StatsPage'
import { SettingsPage } from './pages/SettingsPage'
import { Updates, useUpdates } from './Updates'

export type Tab = 'library' | 'review' | 'books' | 'stats' | 'settings'

const TABS: { key: Tab; icon: LucideIcon; label: string }[] = [
  { key: 'review', icon: BookOpenCheck, label: '今日学习' },
  { key: 'library', icon: Library, label: '生词本' },
  { key: 'books', icon: BookMarked, label: '我的词书' },
  { key: 'stats', icon: ChartNoAxesColumn, label: '学习统计' },
  { key: 'settings', icon: Settings2, label: '设置' }
]

export default function App(): React.JSX.Element {
  const [tab, setTab] = useState<Tab>('review')
  const [direction, setDirection] = useState<'forward' | 'back'>('forward')
  const nav = useRef<HTMLElement>(null)
  const marker = useRef<HTMLSpanElement>(null)
  const theme = useTheme()
  const [wordId, setWordId] = useState<number>()
  const [refreshKey, setRefreshKey] = useState(0)
  const [lookupJump, setLookupJump] = useState(0)
  // 从学习页数据卡点进生词本时携带的学习状态筛选
  const [libraryStatus, setLibraryStatus] = useState<ReviewWordStatus | undefined>(undefined)
  const [aboutOpen, setAboutOpen] = useState(false)
  const updates = useUpdates()

  const navigate = useCallback((next: Tab, filter?: { status?: ReviewWordStatus; id?: number }) => {
    if (filter) {
      setWordId(filter.id)
      setLibraryStatus(filter.status)
      setRefreshKey((k) => k + 1)
    }
    if (tab === next) return
    if (tab === 'settings') setLookupJump(0)
    const index = (key: Tab) => TABS.findIndex((item) => item.key === key)
    setDirection(index(next) > index(tab) ? 'forward' : 'back')
    setTab(next)
  }, [tab])

  useLayoutEffect(() => {
    const menu = nav.current!
    const highlight = marker.current!
    const position = () => {
      const active = menu.querySelector<HTMLElement>('[aria-current="page"]')!
      highlight.style.transform = `translateY(${active.offsetTop}px)`
    }
    position()
    const observer = new ResizeObserver(position)
    observer.observe(menu)
    return () => observer.disconnect()
  }, [tab])

  function openWords(status?: ReviewWordStatus, id?: number): void {
    navigate('library', { status, id })
  }
  const [sidebarWidth, setSidebarWidth] = useState<number>(() => {
    const v = Number(localStorage.getItem('le_sidebar_width'))
    return v >= 168 && v <= 260 ? v : 188
  })
  const draggingRef = useRef(false)
  const widthRef = useRef(sidebarWidth)

  useEffect(() => {
    const off = window.api.onMainNavigate((t) => {
      if (TABS.some((x) => x.key === t)) navigate(t as Tab)
    })
    return off
  }, [navigate])

  // 侧边栏宽度拖拽（带记忆）
  useEffect(() => {
    const onMove = (e: MouseEvent): void => {
      if (!draggingRef.current) return
      const w = Math.min(Math.max(e.clientX, 168), 260)
      widthRef.current = w
      setSidebarWidth(w)
    }
    const onUp = (): void => {
      if (!draggingRef.current) return
      draggingRef.current = false
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
      localStorage.setItem('le_sidebar_width', String(widthRef.current))
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    return () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
  }, [])

  return (
    <div className="flex h-full bg-zinc-950 text-zinc-100">
      {/* 侧边栏 */}
      <aside
        className="flex shrink-0 flex-col border-r border-zinc-800 bg-zinc-900"
        style={{ width: sidebarWidth }}
      >
        <div className="flex items-center gap-2 px-4 pb-2 pt-6">
          <img src={iconUrl} alt="LearnEnglish" className="h-8 w-8 rounded-lg" />
          <div className="text-sm font-semibold text-zinc-100">LearnEnglish</div>
        </div>
        <nav ref={nav} className="app-nav relative mt-6 flex flex-1 flex-col gap-1.5 px-3 pb-3">
          <span ref={marker} className="nav-highlight" aria-hidden />
          {TABS.map(({ key, icon: Icon, label }) => (
            <button key={key} aria-current={tab === key ? 'page' : undefined}
              onClick={() => {
                if (key === 'library') openWords()
                else navigate(key)
              }}
              className={`relative flex h-10 items-center gap-3 rounded-md px-3 text-sm transition-colors ${
                tab === key ? 'font-semibold text-teal-300' : 'text-zinc-400 hover:bg-zinc-800/70'
              } ${key === 'settings' ? 'mt-auto' : ''}`}>
              <Icon size={18} />{label}
            </button>
          ))}
        </nav>
        <footer className="mx-3 mb-3 flex items-center justify-between gap-1 border-t border-zinc-800 pt-3">
          <button onClick={() => setAboutOpen(true)} title="关于与更新"
            className="flex min-w-0 items-center gap-2 rounded-md px-2 py-2 text-xs text-zinc-500 hover:bg-zinc-800 hover:text-teal-300">
            <Info size={14}/>{updates.version ? <span className="text-teal-300">有新版本</span> : 'v' + __APP_VERSION__}
          </button>
          <button className="tool theme-toggle" title={theme === 'dark' ? '切换到浅色' : '切换到深色'}
            onClick={(e) => {
              if (e.detail) e.currentTarget.blur()
              void chooseTheme(e, theme === 'dark' ? 'light' : 'dark')
            }}>
            <Sun className="theme-sun"/><Moon className="theme-moon"/>
          </button>
        </footer>
      </aside>

      {/* 拖拽分隔条 */}
      <div
        className="relative -mx-0.5 w-1 shrink-0 cursor-col-resize transition-colors hover:bg-teal-500/50"
        onMouseDown={(e) => {
          e.preventDefault()
          draggingRef.current = true
          document.body.style.cursor = 'col-resize'
          document.body.style.userSelect = 'none'
        }}
      />

      {/* 内容区 */}
      <div className="flex min-w-0 flex-1 flex-col">
        <QuickLookup onOpenSettings={() => {
          setLookupJump((n) => n + 1)
          navigate('settings')
        }} />
        <main data-direction={direction} className="min-h-0 flex-1 overflow-hidden bg-zinc-950">
          {tab === 'library' && <LibraryPage key={refreshKey} initialStatus={libraryStatus} initialId={wordId} />}
          {tab === 'books' && <BooksPage onStudy={() => navigate('review')} />}
          {/* 学习页常驻挂载：切走再切回，进行中的会话不重置 */}
          <div className={`h-full ${tab === 'review' ? '' : 'hidden'}`}>
            <ReviewPage active={tab === 'review' && !aboutOpen} onOpenWords={openWords} />
          </div>
          {tab === 'stats' && <StatsPage key={refreshKey} />}
          {tab === 'settings' && <SettingsPage lookupJump={lookupJump} />}
        </main>
      </div>

      {/* 关于弹窗：点背景或 Esc 关闭 */}
      <Dialog.Root open={aboutOpen} onOpenChange={setAboutOpen}>
        <Dialog.Portal>
          <Dialog.Backdrop className="modal-shade" />
          <Dialog.Popup aria-label="关于与更新" className="modal-panel text-center">
            <img src={iconUrl} alt="LearnEnglish" className="mx-auto h-14 w-14 rounded-xl" />
            <div className="mt-3 text-base font-semibold text-zinc-100">LearnEnglish</div>
            <div className="mt-0.5 text-xs text-zinc-500">v{__APP_VERSION__}</div>
            <p className="mt-3 text-xs leading-5 text-zinc-400">
              快捷查词 + AI 讲解 + 间隔重复复习的英语学习工具
            </p>
            <div className="mt-4"><Updates status={updates} /></div>
            <button
              onClick={() =>
                void window.api.openExternal('https://github.com/minecraftbucuo/LearnEnglish')
              }
              className="mt-5 flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-zinc-800 px-4 py-2 text-xs text-zinc-400 transition hover:border-zinc-600 hover:text-zinc-200"
            >
              <svg viewBox="0 0 16 16" fill="currentColor" className="h-4 w-4" aria-hidden>
                <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8z" />
              </svg>
              GitHub 仓库
            </button>
            <Dialog.Close
              className="mt-2 w-full cursor-pointer rounded-lg bg-zinc-800 px-4 py-2 text-xs text-zinc-300 transition hover:bg-zinc-700"
            >
              关闭
            </Dialog.Close>
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  )
}
