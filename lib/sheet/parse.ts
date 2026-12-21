import * as XLSX from "xlsx"

// Reads an xlsx or csv file into what the sheet view shows: each visible
// sheet's size, column widths, merged cells and frozen panes, and its cells
// as the text Excel would show (number and date formats applied, formulas
// as their stored value). Rows come in chunks of CHUNK_ROWS, so a page
// fetches only the rows in view. Pure: no file, network or database. It
// runs in its own process (scripts/sheet-worker.ts), never in the server.

export const SHEET_LIMITS = {
  /** The file itself. */
  bytes: 20 * 1024 * 1024,
  /** An xlsx once unzipped. */
  unzipped: 400 * 1024 * 1024,
  /** Rows in one sheet. */
  rows: 200_000,
  /** Columns in one sheet. */
  cols: 1_000,
  /** Cells in the whole workbook, empty ones in range included. */
  cells: 4_000_000,
}

export const CHUNK_ROWS = 2_000

/** A cell's text; in brackets when it holds a number or a date, which the
 * view aligns right as Excel does. Empty cells are "". */
export type Cell = string | [string]

export type SheetInfo = {
  name: string
  rows: number
  cols: number
  /** Each column's width in pixels; 0 is a hidden column. */
  widths: number[]
  /** [first row, first column, last row, last column], 0-based. */
  merges: [number, number, number, number][]
  /** Rows and columns frozen at the top and the left. */
  freeze: { rows: number; cols: number }
  chunks: number
}

export type WorkbookInfo = {
  sheets: SheetInfo[]
  chunkRows: number
  /** What the file has that the view does not show. */
  has: { charts: boolean; macros: boolean }
}

export type ParsedWorkbook = {
  info: WorkbookInfo
  /** chunks[sheet][chunk] = rows of cells. */
  chunks: Cell[][][][]
}

/** A file the view will not open, and why, in words for the member. The
 * message never quotes the file. */
export class SheetRefusal extends Error {}

const DEFAULT_WIDTH = 64

const n = (value: number) => value.toLocaleString("en-US")

export function parseSheet(
  kind: "xlsx" | "csv",
  bytes: Uint8Array,
  name = "工作表1"
): ParsedWorkbook {
  if (bytes.byteLength > SHEET_LIMITS.bytes)
    throw new SheetRefusal(
      `試算表最大 ${SHEET_LIMITS.bytes / 1024 / 1024} MB，這個檔案太大`
    )
  return kind === "csv" ? fromCsv(bytes, name) : fromXlsx(bytes)
}

function fromXlsx(bytes: Uint8Array): ParsedWorkbook {
  const unzipped = unzippedSize(bytes)
  if (unzipped === null) throw new SheetRefusal("這不是有效的 Excel 檔案")
  if (unzipped > SHEET_LIMITS.unzipped)
    throw new SheetRefusal("這個活頁簿解開後太大，Viewer 打不開")
  let book: XLSX.WorkBook
  try {
    book = XLSX.read(bytes, {
      type: "array",
      dense: true,
      cellNF: true,
      cellStyles: true,
      bookFiles: true,
    })
  } catch {
    throw new SheetRefusal("讀不出這個 Excel 檔案")
  }
  const files = (book as { files?: Record<string, { content?: Uint8Array }> })
    .files
  const paths =
    (book as { Directory?: { sheets?: string[] } }).Directory?.sheets ?? []
  const keys = Object.keys(files ?? {})
  const has = {
    charts: keys.some((key) => /^xl\/charts\/chart/i.test(key)),
    macros: keys.some((key) => /vbaProject\.bin$/i.test(key)),
  }
  const visible = book.SheetNames.map((sheetName, index) => ({
    sheetName,
    index,
  })).filter(({ index }) => !book.Workbook?.Sheets?.[index]?.Hidden)
  countCells(visible.map(({ sheetName }) => book.Sheets[sheetName]))
  const sheets: SheetInfo[] = []
  const chunks: Cell[][][][] = []
  for (const { sheetName, index } of visible) {
    const sheet = book.Sheets[sheetName]
    const xml = files?.[paths[index]?.replace(/^\//, "") ?? ""]?.content
    const read = readSheet(sheet, (cell) => {
      if (!cell || cell.t === "z") return ""
      const text = cell.w ?? (cell.v == null ? "" : String(cell.v))
      return cell.t === "n" || cell.t === "d" ? [text] : text
    })
    sheets.push({
      name: sheetName,
      ...read.info,
      freeze: xml ? frozen(Buffer.from(xml).toString("utf8")) : none(),
    })
    chunks.push(read.chunks)
  }
  if (sheets.length === 0)
    throw new SheetRefusal("這個活頁簿沒有可以顯示的工作表")
  return { info: { sheets, chunkRows: CHUNK_ROWS, has }, chunks }
}

function fromCsv(bytes: Uint8Array, name: string): ParsedWorkbook {
  const text = decode(bytes)
  const firstLine = text.slice(0, text.search(/\r?\n|$/))
  const counts = [",", ";", "\t"].map(
    (separator) => [separator, firstLine.split(separator).length] as const
  )
  const [separator] = counts.reduce((best, next) =>
    next[1] > best[1] ? next : best
  )
  let book: XLSX.WorkBook
  try {
    book = XLSX.read(text, {
      type: "string",
      raw: true,
      dense: true,
      FS: separator,
    })
  } catch {
    throw new SheetRefusal("讀不出這個 CSV 檔案")
  }
  const sheet = book.Sheets[book.SheetNames[0]]
  countCells([sheet])
  const read = readSheet(sheet, (cell) => {
    const value = cell?.v == null ? "" : String(cell.v)
    return /^[-+]?[\d,]*\.?\d+%?$/.test(value.trim()) ? [value] : value
  })
  return {
    info: {
      sheets: [{ name, ...read.info, freeze: none() }],
      chunkRows: CHUNK_ROWS,
      has: { charts: false, macros: false },
    },
    chunks: [read.chunks],
  }
}

/** UTF-8 (with or without a byte order mark), else Big5, which is what
 * Excel in Taiwan saves a CSV as. */
function decode(bytes: Uint8Array) {
  try {
    return new TextDecoder("utf-8", { fatal: true })
      .decode(bytes)
      .replace(/^\uFEFF/, "")
  } catch {
    try {
      return new TextDecoder("big5", { fatal: true }).decode(bytes)
    } catch {
      throw new SheetRefusal("CSV 要是 UTF-8 或 Big5 編碼")
    }
  }
}

const none = () => ({ rows: 0, cols: 0 })

function sizeOf(sheet: XLSX.WorkSheet) {
  const ref = sheet["!ref"]
  if (!ref) return { rows: 0, cols: 0 }
  const range = XLSX.utils.decode_range(ref)
  return { rows: range.e.r + 1, cols: range.e.c + 1 }
}

function countCells(sheets: XLSX.WorkSheet[]) {
  let cells = 0
  sheets.forEach((sheet, index) => {
    const { rows, cols } = sizeOf(sheet)
    const which = sheets.length > 1 ? `第 ${index + 1} 個工作表` : "這個工作表"
    if (rows > SHEET_LIMITS.rows)
      throw new SheetRefusal(
        `${which}有 ${n(rows)} 列，Viewer 最多顯示 ${n(SHEET_LIMITS.rows)} 列`
      )
    if (cols > SHEET_LIMITS.cols)
      throw new SheetRefusal(
        `${which}有 ${n(cols)} 欄，Viewer 最多顯示 ${n(SHEET_LIMITS.cols)} 欄`
      )
    cells += rows * cols
  })
  if (cells > SHEET_LIMITS.cells)
    throw new SheetRefusal(
      `這個檔案有 ${n(cells)} 格，Viewer 最多顯示 ${n(SHEET_LIMITS.cells)} 格`
    )
}

function readSheet(
  sheet: XLSX.WorkSheet,
  text: (cell: XLSX.CellObject | undefined) => Cell
) {
  const { rows, cols } = sizeOf(sheet)
  const data = (sheet["!data"] ?? []) as (XLSX.CellObject | undefined)[][]
  const chunks: Cell[][][] = []
  for (let start = 0; start < rows; start += CHUNK_ROWS) {
    const chunk: Cell[][] = []
    for (let r = start; r < Math.min(rows, start + CHUNK_ROWS); r++) {
      const row = data[r] ?? []
      const cells: Cell[] = []
      for (let c = 0; c < Math.min(cols, row.length); c++)
        cells.push(text(row[c]))
      // Trailing empty cells carry nothing.
      while (cells.length && cells[cells.length - 1] === "") cells.pop()
      chunk.push(cells)
    }
    chunks.push(chunk)
  }
  const widths = Array.from({ length: cols }, (_, c) =>
    widthOf(sheet["!cols"]?.[c])
  )
  const merges = (sheet["!merges"] ?? [])
    .filter((m) => m.s.r < rows && m.s.c < cols)
    .map(
      (m) =>
        [
          m.s.r,
          m.s.c,
          Math.min(m.e.r, rows - 1),
          Math.min(m.e.c, cols - 1),
        ] as [number, number, number, number]
    )
  return { info: { rows, cols, widths, merges, chunks: chunks.length }, chunks }
}

// Excel stores a width in characters of the default font, padding included;
// at 100% that font's digit is 7 px wide.
function widthOf(col: XLSX.ColInfo | undefined) {
  if (!col) return DEFAULT_WIDTH
  if (col.hidden) return 0
  const px =
    col.width != null
      ? Math.trunc(((256 * col.width + Math.trunc(128 / 7)) / 256) * 7)
      : (col.wpx ?? DEFAULT_WIDTH)
  return Math.max(0, Math.min(1_000, Math.round(px)))
}

/** The frozen pane of a sheet's XML, if any. */
export function frozen(xml: string) {
  const pane = xml.match(/<pane\b[^>]*>/)?.[0]
  if (!pane || !/state="frozen(Split)?"/.test(pane)) return none()
  const attr = (key: string) =>
    Math.max(
      0,
      Math.trunc(Number(pane.match(new RegExp(`${key}="([\\d.]+)"`))?.[1] ?? 0))
    )
  return {
    rows: Math.min(attr("ySplit"), 50),
    cols: Math.min(attr("xSplit"), 20),
  }
}

/** The total unzipped size of a zip file from its central directory, or
 * null when it is no zip. A zip64 archive counts as too big. */
export function unzippedSize(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const min = Math.max(0, bytes.byteLength - 22 - 0xffff)
  let end = -1
  for (let at = bytes.byteLength - 22; at >= min; at--)
    if (view.getUint32(at, true) === 0x06054b50) {
      end = at
      break
    }
  if (end < 0) return null
  const count = view.getUint16(end + 10, true)
  let at = view.getUint32(end + 16, true)
  if (count === 0xffff || at === 0xffffffff) return Infinity
  let total = 0
  for (let i = 0; i < count; i++) {
    if (at + 46 > bytes.byteLength || view.getUint32(at, true) !== 0x02014b50)
      return null
    const size = view.getUint32(at + 24, true)
    if (size === 0xffffffff) return Infinity
    total += size
    at +=
      46 +
      view.getUint16(at + 28, true) +
      view.getUint16(at + 30, true) +
      view.getUint16(at + 32, true)
  }
  return total
}
