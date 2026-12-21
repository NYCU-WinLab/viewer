import type { Cell, SheetInfo } from "@/lib/sheet/parse"

// A sheet's cover for the home page: its first rows drawn as an SVG grid,
// as the sheet view shows them at the top left. Built from the first chunk;
// nothing is stored.

const W = 640
const H = 400
const ROW = 28
const PAD = 12

const escape = (text: string) =>
  text.replace(
    /[<>&"]/g,
    (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" })[c]!
  )

export function sheetCover(sheet: SheetInfo, rows: Cell[][]) {
  const lines: string[] = []
  const xs: number[] = [PAD]
  for (const width of sheet.widths) {
    if (xs[xs.length - 1] >= W) break
    xs.push(xs[xs.length - 1] + Math.round(width * 1.25))
  }
  const shown = Math.ceil(H / ROW)
  for (let r = 0; r < shown; r++) {
    const y = r * ROW
    lines.push(`<line x1="0" y1="${y + ROW}" x2="${W}" y2="${y + ROW}"/>`)
    const row = rows[r] ?? []
    for (let c = 0; c + 1 < xs.length; c++) {
      const cell = row[c]
      const text = typeof cell === "string" ? cell : (cell?.[0] ?? "")
      const width = xs[c + 1] - xs[c]
      if (!text || width < 8) continue
      const max = Math.max(1, Math.floor((width - 10) / 8))
      const shownText = escape(text.length > max ? text.slice(0, max) : text)
      const right = typeof cell !== "string"
      lines.push(
        `<text x="${right ? xs[c + 1] - 4 : xs[c] + 4}" y="${y + 19}"${right ? ' text-anchor="end"' : ""}>${shownText}</text>`
      )
    }
  }
  for (const x of xs.slice(1))
    lines.push(`<line x1="${x}" y1="0" x2="${x}" y2="${H}"/>`)
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"><style>rect{fill:white}g{stroke:gainsboro}text{fill:black}@media (prefers-color-scheme:dark){rect{fill:black}g{stroke:dimgray}text{fill:silver}}</style><rect width="${W}" height="${H}"/><g stroke-width="1">${lines.filter((l) => l.startsWith("<line")).join("")}</g><g font-family="sans-serif" font-size="15" stroke="none">${lines.filter((l) => l.startsWith("<text")).join("")}</g></svg>`
}
