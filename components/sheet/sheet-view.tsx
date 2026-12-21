"use client"

import * as React from "react"

import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Toolbar } from "@/components/ui/toolbar"
import type { Cell, SheetInfo, WorkbookInfo } from "@/lib/sheet/parse"
import { cn } from "@/lib/utils"

// An xlsx or csv version, read only: one tab per sheet and a grid that
// draws only the cells in view, so a 100,000-row sheet scrolls like a short
// one. Rows come from /files in chunks as they scroll into view. Frozen
// rows and columns stay put, merged cells span their range, columns keep
// the file's widths. Sheets take no marks or notes.

const ROW = 28
const HEAD = 28
// Excel sizes columns for an 11 pt font; cells here use the body size.
const SCALE = 1.25
const KEEP_CHUNKS = 24

export function SheetView({
  documentId,
  version,
  workbook,
  actions,
}: {
  documentId: string
  version: number
  workbook: WorkbookInfo
  actions?: React.ReactNode
}) {
  const [index, setIndex] = React.useState(0)
  const sheet = workbook.sheets[index]
  const missing = [
    workbook.has.charts && "圖表",
    workbook.has.macros && "巨集",
  ].filter(Boolean)
  return (
    <div className="flex flex-col gap-4 pb-24">
      {(workbook.sheets.length > 1 || missing.length > 0) && (
        <div className="flex flex-wrap items-center justify-between gap-4">
          {workbook.sheets.length > 1 ? (
            <Tabs
              value={index}
              onValueChange={(value) => setIndex(Number(value))}
              className="max-w-full min-w-0"
            >
              <TabsList className="max-w-full overflow-x-auto">
                {workbook.sheets.map((one, at) => (
                  <TabsTrigger key={at} value={at} className="flex-none">
                    {one.name}
                  </TabsTrigger>
                ))}
              </TabsList>
            </Tabs>
          ) : (
            <span />
          )}
          {missing.length > 0 && (
            <p className="text-muted-foreground">
              未顯示：{missing.join("、")}
            </p>
          )}
        </div>
      )}
      <SheetGrid
        key={`${version} ${index}`}
        sheet={sheet}
        chunkRows={workbook.chunkRows}
        chunkUrl={(chunk) =>
          `/files/${documentId}/${version}/sheets/v${version}-sheet-${index}-${chunk}.json`
        }
      />
      {actions && (
        <div className="fixed inset-x-0 bottom-4 z-30 flex justify-center px-4">
          <Toolbar aria-label="工具" className="max-w-full overflow-x-auto">
            {actions}
          </Toolbar>
        </div>
      )}
    </div>
  )
}

/** A ref that sets where an element sits; numbers are pixels. Positions
 * change on every scroll frame, so they are set here, not as classes. */
function place(box: Record<string, number | string>) {
  return (element: HTMLElement | null) => {
    if (!element) return
    for (const [key, value] of Object.entries(box))
      element.style.setProperty(
        key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`),
        typeof value === "number" ? `${value}px` : value
      )
  }
}

/** A, B, …, Z, AA, AB, … */
function letters(col: number) {
  let name = ""
  for (let n = col + 1; n > 0; n = Math.floor((n - 1) / 26))
    name = String.fromCharCode(65 + ((n - 1) % 26)) + name
  return name
}

/** The last index i with xs[i] <= x (xs ascending). */
function bisect(xs: number[], x: number) {
  let lo = 0
  let hi = xs.length - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (xs[mid] <= x) lo = mid
    else hi = mid - 1
  }
  return lo
}

function useChunks(chunkUrl: (chunk: number) => string) {
  const cache = React.useRef(new Map<number, Cell[][]>())
  const asked = React.useRef(new Set<number>())
  const [, setLoaded] = React.useState(0)
  const [failed, setFailed] = React.useState(false)
  const get = React.useCallback(
    (chunk: number) => {
      const rows = cache.current.get(chunk)
      if (rows) {
        // Most recently used last, so the oldest leave first.
        cache.current.delete(chunk)
        cache.current.set(chunk, rows)
        return rows
      }
      if (!asked.current.has(chunk)) {
        asked.current.add(chunk)
        fetch(chunkUrl(chunk))
          .then((response) => {
            if (!response.ok) throw new Error(String(response.status))
            return response.json() as Promise<Cell[][]>
          })
          .then((rows) => {
            cache.current.set(chunk, rows)
            asked.current.delete(chunk)
            while (cache.current.size > KEEP_CHUNKS)
              cache.current.delete(cache.current.keys().next().value!)
            setLoaded((n) => n + 1)
          })
          .catch(() => setFailed(true))
      }
      return undefined
    },
    [chunkUrl]
  )
  return { get, failed }
}

function SheetGrid({
  sheet,
  chunkRows,
  chunkUrl,
}: {
  sheet: SheetInfo
  chunkRows: number
  chunkUrl: (chunk: number) => string
}) {
  const scroller = React.useRef<HTMLDivElement>(null)
  const [view, setView] = React.useState({ top: 0, left: 0, w: 0, h: 0 })
  // The URL builder changes identity each render; its chunks do not.
  const url = React.useRef(chunkUrl)
  const { get, failed } = useChunks(
    React.useCallback((chunk: number) => url.current(chunk), [])
  )

  React.useEffect(() => {
    const el = scroller.current!
    let frame = 0
    const measure = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() =>
        setView({
          top: el.scrollTop,
          left: el.scrollLeft,
          w: el.clientWidth,
          h: el.clientHeight,
        })
      )
    }
    measure()
    el.addEventListener("scroll", measure, { passive: true })
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => {
      cancelAnimationFrame(frame)
      el.removeEventListener("scroll", measure)
      observer.disconnect()
    }
  }, [])

  const gutter = 16 + 10 * String(Math.max(1, sheet.rows)).length
  const widths = React.useMemo(
    () => sheet.widths.map((width) => Math.round(width * SCALE)),
    [sheet.widths]
  )
  const xs = React.useMemo(() => {
    const out = [0]
    for (const width of widths) out.push(out[out.length - 1] + width)
    return out
  }, [widths])
  const fr = Math.min(sheet.freeze.rows, sheet.rows)
  const fc = Math.min(sheet.freeze.cols, sheet.cols)
  const frozenH = fr * ROW
  const frozenW = xs[fc]
  const totalW = gutter + xs[sheet.cols]
  const totalH = HEAD + sheet.rows * ROW

  const { top, left, w, h } = view
  const rowsFrom = Math.max(fr, Math.floor((top + frozenH) / ROW))
  const rowsTo = Math.min(sheet.rows, Math.ceil((top + h - HEAD) / ROW) + 1)
  const colsFrom = Math.max(fc, bisect(xs, left + frozenW))
  const colsTo = Math.min(sheet.cols, bisect(xs, left + w - gutter) + 1)
  const rowRanges: [number, number][] = [
    [0, fr],
    [rowsFrom, rowsTo],
  ]
  const colRanges: [number, number][] = [
    [0, fc],
    [colsFrom, colsTo],
  ]

  const cellAt = (r: number, c: number): Cell => {
    const rows = get(Math.floor(r / chunkRows))
    return rows?.[r % chunkRows]?.[c] ?? ""
  }

  // Where a cell sits inside the fixed frame: frozen parts do not move.
  const x = (c: number) => gutter + xs[c] - (c >= fc ? left : 0)
  const y = (r: number) => HEAD + r * ROW - (r >= fr ? top : 0)

  const visibleMerges = sheet.merges.filter(
    ([r1, c1, r2, c2]) =>
      rowRanges.some(([from, to]) => r1 < to && r2 >= from) &&
      colRanges.some(([from, to]) => c1 < to && c2 >= from)
  )
  const covered = new Set<string>()
  for (const [r1, c1, r2, c2] of visibleMerges)
    for (const rows of rowRanges)
      for (let r = Math.max(r1, rows[0]); r <= Math.min(r2, rows[1] - 1); r++)
        for (const cols of colRanges)
          for (
            let c = Math.max(c1, cols[0]);
            c <= Math.min(c2, cols[1] - 1);
            c++
          )
            covered.add(`${r} ${c}`)

  // Four panes, each clipped to its part of the frame, so cells that
  // scroll never draw over the frozen ones.
  const panes = [
    { frozenRows: true, frozenCols: true, z: "z-3" },
    { frozenRows: true, frozenCols: false, z: "z-2" },
    { frozenRows: false, frozenCols: true, z: "z-2" },
    { frozenRows: false, frozenCols: false, z: "z-1" },
    // Merges that start in the frozen columns and reach past them, above
    // the line where the frozen columns end, as Excel draws them.
    { frozenRows: true, frozenCols: "across", z: "z-5" },
    { frozenRows: false, frozenCols: "across", z: "z-5" },
  ]

  const cellBox = (
    key: string,
    r: number,
    c: number,
    width: number,
    height: number,
    clip: { x: number; y: number }
  ) => {
    const cell = cellAt(r, c)
    const text = typeof cell === "string" ? cell : cell[0]
    return (
      <div
        key={key}
        role="gridcell"
        className={cn(
          "absolute truncate border-r border-b border-border bg-background px-1.5 whitespace-pre",
          typeof cell !== "string" && "text-right tabular-nums"
        )}
        ref={place({
          left: x(c) - clip.x,
          top: y(r) - clip.y,
          width,
          height,
          lineHeight: `${ROW - 1}px`,
        })}
      >
        {text}
      </div>
    )
  }

  return (
    <div
      ref={scroller}
      role="grid"
      aria-label={sheet.name}
      aria-rowcount={sheet.rows}
      aria-colcount={sheet.cols}
      tabIndex={0}
      className="relative sheet-frame overflow-auto rounded-control border border-border text-body outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
    >
      <div ref={place({ width: totalW, height: totalH })} className="relative">
        <div
          className="sticky top-0 left-0 overflow-hidden"
          ref={place({ width: w, height: h })}
        >
          {sheet.rows === 0 && (
            <p className="p-4 text-muted-foreground">這個工作表是空的</p>
          )}
          {failed && (
            <p className="absolute inset-x-0 top-12 z-10 text-center text-destructive">
              有些列載入失敗，重新整理再試一次
            </p>
          )}
          {panes.map((pane, at) => {
            const rows = rowRanges[pane.frozenRows ? 0 : 1]
            const across = pane.frozenCols === "across"
            const cols: [number, number] = across
              ? [0, 0]
              : colRanges[pane.frozenCols ? 0 : 1]
            const clip = {
              x: pane.frozenCols ? gutter : gutter + frozenW,
              y: pane.frozenRows ? HEAD : HEAD + frozenH,
            }
            const cells: React.ReactNode[] = []
            for (let r = rows[0]; r < rows[1]; r++)
              for (let c = cols[0]; c < cols[1]; c++) {
                if (!widths[c] || covered.has(`${r} ${c}`)) continue
                cells.push(cellBox(`${r} ${c}`, r, c, widths[c], ROW, clip))
              }
            for (const [r1, c1, r2, c2] of visibleMerges)
              // A merge belongs to the pane of its first cell.
              if (
                r1 < fr === pane.frozenRows &&
                (across
                  ? c1 < fc && c2 >= fc
                  : c1 < fc === pane.frozenCols && (c1 >= fc || c2 < fc))
              )
                cells.push(
                  cellBox(
                    `m ${r1} ${c1}`,
                    r1,
                    c1,
                    xs[c2 + 1] - xs[c1],
                    (r2 - r1 + 1) * ROW,
                    clip
                  )
                )
            return (
              <div
                key={at}
                role="rowgroup"
                className={cn("absolute overflow-hidden", pane.z)}
                ref={place({
                  left: clip.x,
                  top: clip.y,
                  width: across
                    ? Math.max(0, w - gutter)
                    : pane.frozenCols
                      ? frozenW
                      : Math.max(0, w - gutter - frozenW),
                  height: pane.frozenRows
                    ? frozenH
                    : Math.max(0, h - HEAD - frozenH),
                })}
              >
                {cells}
              </div>
            )
          })}
          {/* Column letters and row numbers, Excel's frame. */}
          <div
            aria-hidden
            className="absolute top-0 z-4 overflow-hidden bg-muted"
            ref={place({
              left: gutter,
              width: Math.max(0, w - gutter),
              height: HEAD,
            })}
          >
            {colRanges.flatMap(([from, to]) =>
              Array.from({ length: Math.max(0, to - from) }, (_, k) => {
                const c = from + k
                if (!widths[c]) return null
                return (
                  <div
                    key={c}
                    className={cn(
                      "absolute truncate border-r border-b border-border text-center text-muted-foreground",
                      c === fc - 1 && "border-r-foreground/40"
                    )}
                    ref={place({
                      left: x(c) - gutter,
                      width: widths[c],
                      height: HEAD,
                      lineHeight: `${HEAD - 1}px`,
                    })}
                  >
                    {letters(c)}
                  </div>
                )
              })
            )}
          </div>
          <div
            aria-hidden
            className="absolute left-0 z-4 overflow-hidden bg-muted"
            ref={place({
              top: HEAD,
              width: gutter,
              height: Math.max(0, h - HEAD),
            })}
          >
            {rowRanges.flatMap(([from, to]) =>
              Array.from({ length: Math.max(0, to - from) }, (_, k) => {
                const r = from + k
                return (
                  <div
                    key={r}
                    className={cn(
                      "absolute w-full border-r border-b border-border pr-1.5 text-right text-muted-foreground tabular-nums",
                      r === fr - 1 && "border-b-foreground/40"
                    )}
                    ref={place({
                      top: y(r) - HEAD,
                      height: ROW,
                      lineHeight: `${ROW - 1}px`,
                    })}
                  >
                    {r + 1}
                  </div>
                )
              })
            )}
          </div>
          <div
            aria-hidden
            className="absolute top-0 left-0 z-5 border-r border-b border-border bg-muted"
            ref={place({ width: gutter, height: HEAD })}
          />
          {/* The lines where the frozen part ends. */}
          {fr > 0 && (
            <div
              aria-hidden
              className="absolute z-4 h-px bg-foreground/40"
              ref={place({ left: 0, right: 0, top: HEAD + frozenH - 1 })}
            />
          )}
          {fc > 0 && (
            <div
              aria-hidden
              className="absolute z-4 w-px bg-foreground/40"
              ref={place({ top: 0, bottom: 0, left: gutter + frozenW - 1 })}
            />
          )}
        </div>
      </div>
    </div>
  )
}
