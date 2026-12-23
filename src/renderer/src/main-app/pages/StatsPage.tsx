import { useEffect, useRef, useState } from 'react'
import type { DailyActivity, ReviewStats } from '@shared/types'

export function StatsPage(): React.JSX.Element {
  const [stats, setStats] = useState<ReviewStats | null>(null)

  useEffect(() => {
    const refresh = () => void window.api.reviewStats().then(setStats)
    refresh()
    const off = window.api.onEntriesChanged(refresh)
    window.addEventListener('focus', refresh)
    return () => { off(); window.removeEventListener('focus', refresh) }
  }, [])

  if (!stats)
    return <div className="flex h-full items-center justify-center text-sm text-zinc-500">加载中…</div>

  return (
    <div className="h-full overflow-y-auto px-6 py-5">
      <h1 className="mb-5 text-base font-semibold text-zinc-100">学习统计</h1>

      {/* 核心指标 */}
      <div className="grid grid-cols-4 divide-x divide-zinc-800 border-y border-zinc-800 py-5">
        {([
          ['已学词条', stats.learned, 'text-teal-300'], ['连续打卡（天）', stats.streakDays, 'text-orange-300'],
          ['已掌握（≥21天）', stats.mastered, 'text-emerald-300'], ['今日正式学习', stats.reviewedToday, 'text-sky-300']
        ] as const).map(([label, value, color]) => (
          <div key={label} className="pl-4"><div className="text-xs text-zinc-400">{label}</div>
            <div className={`mt-1 text-2xl font-semibold tabular-nums ${color}`}>{value}</div>
          </div>
        ))}
      </div>

      <div className="mt-4 grid grid-cols-1 gap-4 xl:grid-cols-3">
        {/* 学习热力图 */}
        <section className="flex min-w-0 flex-col justify-between gap-5 rounded-lg border border-zinc-800 bg-zinc-900 p-5 xl:col-span-2">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-sm font-semibold text-zinc-300">学习热力图</h2>
            <span className="text-xs tabular-nums text-zinc-500">
              近一年学习 {stats.heatmap.filter((c) => c.count > 0).length} 天 · 答题 {stats.heatmap.reduce((a, c) => a + c.count, 0)} 次
            </span>
          </div>
          <Heatmap cells={stats.heatmap} />
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-500">
            <span>词库共 {stats.totalEntries} 条 · 划重点 {stats.starred} 条</span>
            <span className="flex items-center gap-1.5">
              少
              {HEAT_LEVELS.map(({ color, label }) => (
                <span key={color} title={label} className="size-2.5 rounded-[2px]" style={{ background: color }} />
              ))}
              多
            </span>
          </div>
        </section>

        {/* 掌握度环形图 */}
        <section className="rounded-lg border border-zinc-800 bg-zinc-900 p-5">
          <h2 className="mb-4 text-sm font-semibold text-zinc-300">掌握度分布</h2>
          <Donut buckets={stats.buckets} />
        </section>
      </div>

      {/* 近 30 天答题堆叠柱状图 */}
      <section className="mt-4 rounded-lg border border-zinc-800 bg-zinc-900 p-5">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-zinc-300">近 30 天答题</h2>
          <div className="flex items-center gap-3 text-[11px] text-zinc-400">
            <LegendDot color="bg-teal-500" label="认识" />
            <LegendDot color="bg-orange-500" label="模糊" />
            <LegendDot color="bg-red-500" label="不认识" />
          </div>
        </div>
        <StackedBars daily={stats.daily} />
      </section>

      {/* 未来 7 天到期分布 */}
      <section className="mt-4 rounded-lg border border-zinc-800 bg-zinc-900 p-5">
        <h2 className="mb-4 text-sm font-semibold text-zinc-300">未来 7 天到期分布</h2>
        <UpcomingArea upcoming={stats.upcoming} />
      </section>

      <div className="mt-5 rounded-lg bg-zinc-900 px-4 py-3 text-xs leading-6 text-zinc-500 ring-1 ring-zinc-800">
        今日新学 {stats.newToday} 张 · 正式学习 {stats.reviewedToday} 张（去重） · 额外练习 {stats.practiceToday} 次
      </div>
    </div>
  )
}

// ---------- 图表悬浮提示（原生 title 在 Electron/SVG 上不可靠，统一用自绘 tooltip） ----------

interface ChartTip {
  text: string
  left: number
  top: number
  below?: boolean
}

/** tooltip 约占高度（11px 文本 + 上下 padding + 边框） */
const TIP_H = 28

/** 默认显示在触发元素上方，靠近容器边缘时为提示留出空间。 */
function anchorTip(e: React.MouseEvent, wrap: HTMLDivElement | null, text: string, margin = 64): ChartTip | null {
  if (!wrap) return null
  const r = e.currentTarget.getBoundingClientRect()
  const wr = wrap.getBoundingClientRect()
  const center = r.left - wr.left + r.width / 2
  const left = Math.min(Math.max(center, margin), wr.width - margin)
  // 上方放不下且下方有足够空间（如热力图首行）→ 翻到下方
  if (r.top - wr.top - 6 < TIP_H && wr.bottom - r.bottom > TIP_H) {
    return { text, left, top: r.bottom - wr.top + 6, below: true }
  }
  return { text, left, top: r.top - wr.top - 6 }
}

function ChartTipBox({ tip }: { tip: ChartTip | null }): React.JSX.Element | null {
  if (!tip) return null
  return (
    <div
      className="pointer-events-none absolute z-20 whitespace-nowrap rounded-md border border-zinc-700 bg-zinc-950 px-2 py-1 text-[11px] text-zinc-100 shadow-sm"
      style={{
        left: tip.left,
        top: tip.top,
        transform: tip.below ? 'translate(-50%, 0)' : 'translate(-50%, -100%)'
      }}
    >
      {tip.text}
    </div>
  )
}

// ---------- 热力图（列为周，周一到周日从上到下排列） ----------

const HEAT_LEVELS = [
  { max: 0, color: 'var(--heat-empty)', label: '0 次' },
  { max: 2, color: 'var(--heat-low)', label: '1～2 次' },
  { max: 5, color: 'var(--heat-mid)', label: '3～5 次' },
  { max: 9, color: 'var(--heat-high)', label: '6～9 次' },
  { max: Infinity, color: 'var(--heat-peak)', label: '10 次及以上' }
]

function Heatmap({ cells }: { cells: ReviewStats['heatmap'] }): React.JSX.Element | null {
  const wrapRef = useRef<HTMLDivElement>(null)
  const [tip, setTip] = useState<ChartTip | null>(null)
  if (!cells.length) return null

  // 主进程已补齐区间内的每一天。首尾周的空位不代表答题为零的日期。
  const offset = (new Date(cells[0].date + 'T00:00:00').getDay() + 6) % 7
  const weeks = Math.ceil((cells.length + offset) / 7)
  const column = (i: number) => Math.floor((i + offset) / 7) + 2
  const months = cells.flatMap(({ date }, i) => {
    if (i && date.slice(5, 7) === cells[i - 1].date.slice(5, 7)) return []
    return [{ col: column(i), name: Number(date.slice(5, 7)) + '月' }]
  })

  return (
    <div ref={wrapRef} className="relative grid gap-0.5 text-[11px] leading-none text-zinc-500"
      style={{ gridTemplateColumns: `16px repeat(${weeks}, minmax(0, 1fr))` }}>
      <ChartTipBox tip={tip} />
      {months.map(({ col, name }, i) => {
        // 月末开始的短周不要把月份挤到相邻标签或右边界上。
        if ((months[i + 1]?.col ?? weeks + 2) - col < 3) return null
        return <span key={col} className="mb-1.5 whitespace-nowrap" style={{ gridRow: 1, gridColumn: `${col} / span 3` }}>{name}</span>
      })}
      {['一', '三', '五'].map((day, i) => (
        <span key={day} className="self-center text-[10px] leading-[0]" style={{ gridColumn: 1, gridRow: i * 2 + 2 }}>{day}</span>
      ))}
      {cells.map(({ date, count }, i) => (
        <div key={date} role="img" aria-label={`${date} · ${count} 次`}
          aria-current={i === cells.length - 1 ? 'date' : undefined}
          className="aspect-square rounded-[2px] hover:ring-1 hover:ring-zinc-300 aria-[current=date]:ring-1 aria-[current=date]:ring-teal-300"
          onMouseEnter={(e) => setTip(anchorTip(e, wrapRef.current, `${date} · ${count} 次`))}
          onMouseLeave={() => setTip(null)}
          style={{
            gridColumn: column(i), gridRow: (i + offset) % 7 + 2,
            background: HEAT_LEVELS.find((level) => count <= level.max)!.color
          }}
        />
      ))}
    </div>
  )
}

// ---------- 掌握度环形图 ----------

function Donut({
  buckets
}: {
  buckets: { mastered: number; learning: number; fresh: number }
}): React.JSX.Element {
  const total = buckets.mastered + buckets.learning + buckets.fresh
  const segs = [
    { v: buckets.mastered, color: 'var(--accent)', label: '已掌握（≥21天）' },
    { v: buckets.learning, color: 'var(--color-sky-300)', label: '巩固中（1~20天）' },
    { v: buckets.fresh, color: 'var(--color-amber-300)', label: '短时复习（不足 1 天）' }
  ]
  const C = 2 * Math.PI * 44
  // 预计算每段弧长与起点偏移（顺时针接力排布）
  let acc = 0
  const arcs = segs.map((s) => {
    const len = total > 0 ? (s.v / total) * C : 0
    const arc = { color: s.color, len, offset: -acc }
    acc += len
    return arc
  })

  return (
    <div className="flex flex-col items-center gap-4">
      <div className="relative h-[132px] w-[132px]">
        <svg viewBox="0 0 120 120" className="h-full w-full -rotate-90">
          <circle cx="60" cy="60" r="44" fill="none" stroke="var(--color-zinc-800)" strokeWidth="12" />
          {arcs.map(
            (a, i) =>
              segs[i].v > 0 && (
                <circle
                  key={segs[i].label}
                  cx="60"
                  cy="60"
                  r="44"
                  fill="none"
                  stroke={a.color}
                  strokeWidth="12"
                  strokeDasharray={`${a.len} ${C - a.len}`}
                  strokeDashoffset={a.offset}
                />
              )
          )}
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center">
          <div className="text-2xl font-bold tabular-nums text-zinc-100">{total}</div>
          <div className="text-[10px] text-zinc-500">已学词条</div>
        </div>
      </div>
      <div className="w-full space-y-1.5">
        {segs.map((s) => (
          <div key={s.label} className="flex items-center justify-between text-xs">
            <span className="flex items-center gap-2 text-zinc-400">
              <span className="h-2.5 w-2.5 rounded-full" style={{ background: s.color }} />
              {s.label}
            </span>
            <span className="tabular-nums text-zinc-200">
              {s.v}
              {total > 0 && <span className="ml-1 text-zinc-600">{Math.round((s.v / total) * 100)}%</span>}
            </span>
          </div>
        ))}
      </div>
    </div>
  )
}

// ---------- 近 30 天堆叠柱状图 ----------

function LegendDot({ color, label }: { color: string; label: string }): React.JSX.Element {
  return (
    <span className="flex items-center gap-1.5">
      <span className={`h-2.5 w-2.5 rounded-full ${color}`} />
      {label}
    </span>
  )
}

function StackedBars({ daily }: { daily: DailyActivity[] }): React.JSX.Element {
  const wrapRef = useRef<HTMLDivElement>(null)
  const [tip, setTip] = useState<ChartTip | null>(null)
  const max = Math.max(1, ...daily.map((d) => d.total))
  const pct = (v: number): string => `${(v / max) * 100}%`
  return (
    <div ref={wrapRef} className="relative" onMouseLeave={() => setTip(null)}>
      <ChartTipBox tip={tip} />
      <div className="flex h-44 items-end gap-[3px]">
        {daily.map((d, i) => (
          <div
            key={d.date}
            onMouseEnter={(e) =>
              setTip(
                anchorTip(
                  e,
                  wrapRef.current,
                  `${d.date.slice(5)} · 共 ${d.total} 次（认识 ${d.known} / 模糊 ${d.fuzzy} / 不认识 ${d.forgot}）`,
                  160
                )
              )
            }
            className="flex min-w-0 flex-1 cursor-default flex-col items-center gap-1"
          >
            <div className="flex h-40 w-full flex-col justify-end overflow-hidden rounded-md bg-zinc-800/40 transition hover:bg-zinc-800">
              <div className="w-full bg-red-500/80" style={{ height: pct(d.forgot) }} />
              <div className="w-full bg-orange-500/80" style={{ height: pct(d.fuzzy) }} />
              <div className="w-full bg-teal-500/90" style={{ height: pct(d.known) }} />
            </div>
            <div className="h-4 whitespace-nowrap text-[10px] leading-4 text-zinc-500">
              {i === daily.length - 1 ? '今天' : i % 5 === 0 ? d.date.slice(5) : ''}
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

// ---------- 未来 7 天到期（平滑面积图） ----------

/** 控制点限制在相邻两天的数值区间，零到期时曲线不会下穿基线。 */
function smoothPath(pts: { x: number; y: number }[]): string {
  if (pts.length < 2) return ''
  let d = `M ${pts[0].x} ${pts[0].y}`
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)]
    const p1 = pts[i]
    const p2 = pts[i + 1]
    const p3 = pts[Math.min(pts.length - 1, i + 2)]
    const c1x = p1.x + (p2.x - p0.x) / 6
    const clamp = (y: number) => Math.max(Math.min(p1.y, p2.y), Math.min(y, Math.max(p1.y, p2.y)))
    const c1y = clamp(p1.y + (p2.y - p0.y) / 6)
    const c2x = p2.x - (p3.x - p1.x) / 6
    const c2y = clamp(p2.y - (p3.y - p1.y) / 6)
    d += ` C ${c1x.toFixed(1)} ${c1y.toFixed(1)} ${c2x.toFixed(1)} ${c2y.toFixed(1)} ${p2.x} ${p2.y}`
  }
  return d
}

function UpcomingArea({
  upcoming
}: {
  upcoming: { date: string; count: number }[]
}): React.JSX.Element {
  const wrapRef = useRef<HTMLDivElement>(null)
  const [tip, setTip] = useState<ChartTip | null>(null)
  const W = 720
  const H = 180
  const padL = 34
  const padR = 34
  const top = 36
  const bottom = 44
  const max = 2 * Math.ceil(Math.max(1, ...upcoming.map((u) => u.count)) / 2)
  const innerW = W - padL - padR
  const baseline = H - bottom
  const pts = upcoming.map((u, i) => ({
    x: padL + (innerW * i) / Math.max(1, upcoming.length - 1),
    y: top + (1 - u.count / max) * (baseline - top),
    count: u.count,
    date: u.date
  }))
  const line = smoothPath(pts)
  const area = `${line} L ${pts[pts.length - 1].x} ${baseline} L ${pts[0].x} ${baseline} Z`
  const midY = top + (baseline - top) / 2

  return (
    <div ref={wrapRef} className="relative" onMouseLeave={() => setTip(null)}>
      <ChartTipBox tip={tip} />
      <svg viewBox={`0 0 ${W} ${H}`} className="h-44 w-full">
        <defs>
          <linearGradient id="upcomingArea" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.22" />
            <stop offset="100%" stopColor="var(--accent)" stopOpacity="0" />
          </linearGradient>
        </defs>
        {/* 参考网格 */}
        <line x1={padL} y1={baseline} x2={W - padR} y2={baseline} stroke="var(--color-zinc-700)" strokeWidth="1" />
        <line
          x1={padL}
          y1={midY}
          x2={W - padR}
          y2={midY}
          stroke="var(--color-zinc-700)"
          strokeWidth="1"
          strokeDasharray="4 4"
          opacity="0.6"
        />
        <text x={padL - 12} y={midY + 4} textAnchor="end" fontSize="11" fill="var(--color-zinc-500)">
          {max / 2}
        </text>
        <text x={padL - 12} y={top + 4} textAnchor="end" fontSize="11" fill="var(--color-zinc-500)">
          {max}
        </text>
        <path d={area} fill="url(#upcomingArea)" />
        <path d={line} fill="none" stroke="var(--accent)" strokeWidth="2.5" strokeLinecap="round" />
        {/* 数据点与标注 */}
        {pts.map((p, i) => (
          <g key={p.date}>
            {/* 透明放大热区，方便悬停 */}
            <circle
              cx={p.x}
              cy={p.y}
              r="12"
              fill="transparent"
              onMouseEnter={(e) =>
                setTip(anchorTip(e, wrapRef.current, `${p.date.slice(5)} · ${p.count} 张到期`))
              }
            />
            <circle
              cx={p.x}
              cy={p.y}
              r={i === 0 ? 5 : 4}
              fill={i === 0 ? 'var(--accent)' : 'var(--color-zinc-900)'}
              stroke="var(--accent)"
              pointerEvents="none"
              strokeWidth="2"
            />
            {p.count > 0 && (
              <text x={p.x} y={p.y - 12} textAnchor="middle" fontSize="12" fontWeight="600" fill="var(--color-zinc-200)">
                {p.count}
              </text>
            )}
            <text x={p.x} y={baseline + 20} textAnchor="middle" fontSize="11" fill="var(--color-zinc-500)">
              {i === 0 ? '今天' : i === 1 ? '明天' : p.date.slice(5)}
            </text>
          </g>
        ))}
      </svg>
    </div>
  )
}
