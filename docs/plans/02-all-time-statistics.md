# 2. "All time" statistics

## Goal

A fifth button, **All time**, next to 7 days, 30 days, 90 days and 1 year.

Activity rows in `events` are never deleted, so the data is there. The route limits `days` to 365, and
the chart draws one column per day, which does not work for several years.

The period affects AI calls, tools, clients, searches and failures. Pages, words, versions, files and the
database size always describe the whole wiki and do not change.

## Decisions

- The API takes `days=all`. A magic number such as `0` would be easy to misread.
- All time starts at the first recorded AI call, not at some fixed date, so the chart has no empty start.
- Columns are days up to 366 days and months beyond that. The server decides and says so in the answer.
- Days and months are UTC everywhere, as `fillDays` already assumes.

## Steps

### 1. Server, `src/server/stats.ts`

Change the types:

```ts
export type CallPoint = { date: string; value: number }

export type Stats = {
  /** Null for all time. */
  days: number | null
  /** AI calls over the period. A month is named by its first day. */
  calls: { bucket: 'day' | 'month'; points: CallPoint[] }
  // … replaces callsPerDay, the rest stays
}
```

`collectStats(sql, thresholds, days: number | null = 30, staleDays = 180)`:

1. With `days === null`, read `SELECT min(ts) FROM events WHERE tool <> 'search'` first. If it is null,
   there were no AI calls: return no points.
2. `since` is that timestamp, or the start of the period as today. **Only the chart** uses the first AI
   call. For the other queries all time means `new Date(0)`, or your own searches from before the first
   AI call would be missing from the top searches.
3. The bucket is `month` when the span is longer than 366 days.
4. Query with the bucket from a fixed pair, never from the request:

   ```sql
   SELECT to_char(date_trunc(${bucket}, ts AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS date,
          count(*)::int AS n
   ```

   `AT TIME ZONE 'UTC'` also removes today's dependence on the database session's time zone.
5. Fill the gaps. Keep `fillDays`, and add `fillMonths(points, first, now)`, which lists every month
   from the first to the current one using `Date.UTC(year, month, 1)`.

For all time under 366 days, the number of days is the span from the first day to today, both included.

Route:

```ts
const raw = c.req.query('days')
const days = raw === 'all' ? null : Math.min(Math.max(Number(raw ?? 30) || 30, 1), 365)
```

### 2. Browser

`src/web/api.ts`: `stats: (days: number | null = 30) => get<Stats>(`/stats?days=${days ?? 'all'}`)`.

`src/web/Stats.tsx`:

- Replace `RANGES` with `[{ days: 7, label: '7 days' }, …, { days: null, label: 'All time' }]`. Use the
  label as the React key.
- `period` in `Panels`: *the last 30 days*, *the last year*, or *all time*. Check that every sentence
  reads well, for example *Tool calls from AI clients, all time.*
- Card title: *AI calls per day* or *AI calls per month*, from `data.calls.bucket`.
- `Columns` takes `calls`. Labels and tooltips show *Mar 2026* for months and *Mar 4* for days. Parse
  the date as local midnight, as `day()` does now, so it does not slip to the day before.
- The figure's `aria-label` names the bucket too.
- With `points.length === 0`, show the existing *No AI calls in this period.* `points[0]!` would crash.
- While another period loads, the old numbers stay visible, as today.

Check at 360 px that five buttons fit. If not, let `.segmented` wrap inside `.plain-head`.

### 3. README

In **The wiki → Statistics**, mention the periods up to all time.

## Tests

`src/server/stats.test.ts`:

- Existing test: `callsPerDay` becomes `calls.points`, and `calls.bucket` is `day`.
- All time without any events: no points and no error.
- All time with a first call 10 days ago: 11 daily points.
- All time with a first call 3 years ago: monthly points, gaps are zero, and the sum equals the calls.
- A one-year period leaves out that old call, all time includes it, also in `byTool` and `byActor`.
- An owner search older than the first AI call shows in `topQueries` for all time.
- `fillMonths` across a year change, and when today is the 31st.

Insert old events with explicit timestamps, since `recordEvent` always uses now.

Route test in `app.test.ts`: `days=all` gives `days: null`, `days=9999` gives 365, `days=x` gives 30.

## Done when

- [ ] **All time** works on an empty wiki, a new one and one with years of data.
- [ ] The other four periods show the same numbers as before.
- [ ] `bun run check` passes.
