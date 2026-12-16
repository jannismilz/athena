/**
 * `/stats`: v1's dashboard panels. What is in the wiki, what the AIs did with it, whether
 * search keeps up, and how much space uploads and the database take.
 */

import { useEffect, useState } from 'react'
import { api, type Stats as Data, errorText } from './api.ts'
import { Link, pageHref } from './router.tsx'
import { fullTime, timeAgo } from './ui.tsx'

type Bar = Data['byTool'][number]
type QueryRow = Data['topQueries'][number]
type PageRow = Data['largest'][number]

const RANGES = [7, 30, 90, 365]
const number = new Intl.NumberFormat()
const n = (value: number) => number.format(value)

function bytes(value: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let size = value
  let unit = 0
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024
    unit++
  }
  return `${size.toFixed(unit === 0 || size >= 10 ? 0 : 1)} ${units[unit]}`
}

export function Stats() {
  const [days, setDays] = useState(30)
  const [data, setData] = useState<Data | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    let current = true
    api.stats(days).then(
      stats => {
        if (!current) return
        setData(stats)
        setError('')
      },
      e => {
        if (current) setError(errorText(e))
      },
    )
    return () => {
      current = false
    }
  }, [days])

  return (
    <div className="plain-page wide stats">
      <header className="plain-head">
        <h1>Statistics</h1>
        <fieldset className="segmented">
          <legend className="visually-hidden">Period</legend>
          {RANGES.map(range => (
            <button
              key={range}
              type="button"
              aria-pressed={days === range}
              onClick={() => setDays(range)}
            >
              {range === 365 ? '1 year' : `${range} days`}
            </button>
          ))}
        </fieldset>
      </header>
      {error && <p className="error">{error}</p>}
      {!data && !error && <p className="muted">Loading…</p>}
      {data && <Panels data={data} />}
    </div>
  )
}

function Panels({ data }: { data: Data }) {
  const { totals, index } = data
  const calls = data.readCalls + data.writeCalls
  const period = data.days === 365 ? 'the last year' : `the last ${data.days} days`
  return (
    <>
      <div className="tiles">
        <Tile label="Pages" value={n(totals.pages)} hint={`in ${n(totals.spaces)} spaces`} />
        <Tile label="Words" value={n(totals.words)} />
        <Tile label="Versions" value={n(totals.versions)} hint="in the history" />
        <Tile
          label="AI calls"
          value={n(calls)}
          hint={`${n(data.readCalls)} reads · ${n(data.writeCalls)} writes`}
        />
        <Tile label="Files" value={bytes(totals.fileBytes)} hint={`${n(totals.files)} uploads`} />
        <Tile
          label="Database"
          value={bytes(totals.databaseBytes)}
          hint="everything, files included"
        />
        <Tile
          label="Search index"
          value={index.pendingPages ? `${n(index.pendingPages)} waiting` : 'Current'}
          tone={index.pendingPages ? 'warning' : 'good'}
          hint={`${n(index.indexedPages)} of ${n(index.pages)} pages · ${n(index.chunks)} pieces`}
        />
      </div>

      <div className="panels">
        <Card title="AI calls per day" note={`Tool calls from AI clients in ${period}.`} wide>
          <Columns points={data.callsPerDay} />
        </Card>

        <Card title="Calls by tool">
          <Bars rows={data.byTool} empty="No AI calls yet." />
        </Card>
        <Card title="Calls by client">
          <Bars rows={data.byActor} empty="No AI calls yet." />
        </Card>

        <Card title="Top searches">
          <Queries rows={data.topQueries} empty="No searches yet." />
        </Card>
        <Card
          title="Searches that found nothing"
          note="Neither keywords nor meaning matched well: a page may be missing."
          notice={data.poorQueries.length > 0}
        >
          <Queries rows={data.poorQueries} empty="Every search found something." />
        </Card>

        <Card title="Pages per space">
          <Bars rows={data.pagesPerSpace} empty="No spaces yet." />
        </Card>
        <Card
          title="Search index"
          note={index.model ? `Model ${index.model}` : 'No embedding model yet.'}
        >
          <dl className="facts">
            <dt>Indexed pages</dt>
            <dd>
              {n(index.indexedPages)} / {n(index.pages)}
            </dd>
            <dt>Waiting</dt>
            <dd>{n(index.pendingPages)}</dd>
            <dt>Text pieces</dt>
            <dd>{n(index.chunks)}</dd>
          </dl>
        </Card>

        <Card title="Largest pages">
          <Pages rows={data.largest} empty="No pages yet." />
        </Card>
        <Card title="Not edited for half a year">
          <Pages rows={data.stale} empty="Every page was edited recently." />
        </Card>

        {data.failures.length > 0 && (
          <Card title="Failed AI calls" notice wide>
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th style={{ width: '10rem' }}>Tool</th>
                    <th>Error</th>
                    <th className="num" style={{ width: '8rem' }}>
                      When
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {data.failures.map(f => (
                    <tr key={f.ts + f.tool}>
                      <td>
                        <code>{f.tool}</code>
                      </td>
                      <td>{f.error}</td>
                      <td className="num" title={fullTime(f.ts)}>
                        {timeAgo(f.ts)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        )}
      </div>
    </>
  )
}

function Tile({
  label,
  value,
  hint,
  tone,
}: {
  label: string
  value: string
  hint?: string
  tone?: 'good' | 'warning'
}) {
  return (
    <div className={`tile ${tone ?? ''}`}>
      <div className="tile-label">{label}</div>
      <div className="tile-value">{value}</div>
      {hint && <div className="tile-hint">{hint}</div>}
    </div>
  )
}

function Card({
  title,
  note,
  wide,
  notice,
  children,
}: {
  title: string
  note?: string
  wide?: boolean
  notice?: boolean
  children: React.ReactNode
}) {
  return (
    <section className={`panel ${wide ? 'wide' : ''} ${notice ? 'attention' : ''}`}>
      <h2>{title}</h2>
      {note && <p className="panel-note">{note}</p>}
      {children}
    </section>
  )
}

/** A column per day, in SVG so it scales with the card. */
function Columns({ points }: { points: Data['callsPerDay'] }) {
  const max = Math.max(...points.map(p => p.value), 0)
  if (max === 0) return <p className="muted small">No AI calls in this period.</p>
  const width = 720
  const height = 140
  const gap = points.length > 60 ? 0.5 : 2
  const column = width / points.length
  const day = (date: string) =>
    new Date(`${date}T00:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
  return (
    <figure className="columns">
      <svg
        viewBox={`0 0 ${width} ${height + 18}`}
        className="chart"
        role="img"
        aria-label={`AI calls per day, at most ${max} on one day`}
      >
        <line className="grid" x1="0" x2={width} y1="0.5" y2="0.5" />
        <text className="tick" x={width} y="-4" textAnchor="end">
          {n(max)}
        </text>
        {points.map((point, i) => {
          const h = (point.value / max) * height
          return (
            <g key={point.date}>
              <title>{`${day(point.date)}: ${n(point.value)} calls`}</title>
              <rect className="hit" x={i * column} y="0" width={column} height={height} />
              <rect
                className="mark"
                x={i * column + gap / 2}
                y={height - Math.max(h, point.value ? 1.5 : 0)}
                width={Math.max(column - gap, 0.5)}
                height={Math.max(h, point.value ? 1.5 : 0)}
                rx={column > 8 ? 2 : 0}
              />
            </g>
          )
        })}
        <line className="axis" x1="0" x2={width} y1={height + 0.5} y2={height + 0.5} />
        <text className="tick" x="0" y={height + 14}>
          {day(points[0]!.date)}
        </text>
        <text className="tick" x={width} y={height + 14} textAnchor="end">
          {day(points[points.length - 1]!.date)}
        </text>
      </svg>
    </figure>
  )
}

function Bars({ rows, empty }: { rows: Bar[]; empty: string }) {
  if (!rows.length) return <p className="muted small">{empty}</p>
  const max = Math.max(...rows.map(r => r.value), 1)
  return (
    <ul className="bars">
      {rows.map(row => (
        <li key={row.label}>
          <span className="bar-label" title={row.label}>
            {row.label}
          </span>
          <span className="bar-track">
            <span className="bar-fill" style={{ width: `${(row.value / max) * 100}%` }} />
          </span>
          <span className="bar-value">{n(row.value)}</span>
        </li>
      ))}
    </ul>
  )
}

function Queries({ rows, empty }: { rows: QueryRow[]; empty: string }) {
  if (!rows.length) return <p className="muted small">{empty}</p>
  return (
    <div className="table-wrap">
      <table className="table">
        <thead>
          <tr>
            <th>Query</th>
            <th className="num" style={{ width: '4.5rem' }}>
              Times
            </th>
            <th className="num" style={{ width: '7rem' }}>
              Last
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map(row => (
            <tr key={row.query}>
              <td className="wrap">{row.query}</td>
              <td className="num">{n(row.count)}</td>
              <td className="num" title={fullTime(row.lastSeen)}>
                {timeAgo(row.lastSeen)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function Pages({ rows, empty }: { rows: PageRow[]; empty: string }) {
  if (!rows.length) return <p className="muted small">{empty}</p>
  return (
    <div className="table-wrap">
      <table className="table">
        <thead>
          <tr>
            <th>Page</th>
            <th className="num" style={{ width: '5rem' }}>
              Words
            </th>
            <th className="num" style={{ width: '7rem' }}>
              Edited
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map(row => (
            <tr key={row.path}>
              <td className="wrap">
                {row.path ? <Link href={pageHref(row.path)}>{row.title}</Link> : row.title}
              </td>
              <td className="num">{n(row.words)}</td>
              <td className="num" title={fullTime(row.updatedAt)}>
                {timeAgo(row.updatedAt)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
