import { describe, expect, test } from "bun:test"
import * as XLSX from "xlsx"

import {
  CHUNK_ROWS,
  frozen,
  parseSheet,
  SheetRefusal,
  unzippedSize,
} from "@/lib/sheet/parse"

// Made-up workbooks, built here with SheetJS itself.
function xlsx(sheets: Record<string, XLSX.WorkSheet>) {
  const book = XLSX.utils.book_new()
  for (const [name, sheet] of Object.entries(sheets))
    XLSX.utils.book_append_sheet(book, sheet, name)
  return new Uint8Array(XLSX.write(book, { type: "array", bookType: "xlsx" }))
}

describe("xlsx", () => {
  test("formats, formulas, merges, widths and sheets", () => {
    const first = XLSX.utils.aoa_to_sheet([
      ["title"],
      ["when", "amount"],
      [
        { t: "n", v: 46298, z: "yyyy/mm/dd" },
        { t: "n", v: 1234.5, z: "#,##0.00" },
      ],
      ["sum", { t: "n", v: 1234.5, f: "SUM(B3)", z: "#,##0.00" }],
    ])
    first["!merges"] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: 1 } }]
    first["!cols"] = [{ width: 10 }, { hidden: true }]
    const { info, chunks } = parseSheet(
      "xlsx",
      xlsx({ 摘要: first, 第二: XLSX.utils.aoa_to_sheet([[1]]) })
    )
    expect(info.sheets.map((s) => s.name)).toEqual(["摘要", "第二"])
    const sheet = info.sheets[0]
    expect([sheet.rows, sheet.cols]).toEqual([4, 2])
    expect(sheet.merges).toEqual([[0, 0, 0, 1]])
    expect(sheet.widths).toEqual([70, 0])
    expect(chunks[0][0][2]).toEqual([["2026/10/03"], ["1,234.50"]])
    expect(chunks[0][0][3]).toEqual(["sum", ["1,234.50"]])
    expect(info.has).toEqual({ charts: false, macros: false })
  })

  test("rows come in chunks", () => {
    const rows = Array.from({ length: CHUNK_ROWS + 5 }, (_, i) => [i])
    const { info, chunks } = parseSheet(
      "xlsx",
      xlsx({ a: XLSX.utils.aoa_to_sheet(rows) })
    )
    expect(info.sheets[0].chunks).toBe(2)
    expect(chunks[0][1]).toHaveLength(5)
    expect(chunks[0][1][4]).toEqual([[String(CHUNK_ROWS + 4)]])
  })

  test("too many rows is refused with the count, not the content", () => {
    const sheet = XLSX.utils.aoa_to_sheet([["secret"]])
    sheet["!ref"] = "A1:A200001"
    expect(() => parseSheet("xlsx", xlsx({ a: sheet }))).toThrow(/200,001 列/)
  })

  test("not a zip", () => {
    expect(() => parseSheet("xlsx", new TextEncoder().encode("hello"))).toThrow(
      SheetRefusal
    )
  })

  test("unzipped size", () => {
    const bytes = xlsx({ a: XLSX.utils.aoa_to_sheet([["x"]]) })
    expect(unzippedSize(bytes)).toBeGreaterThan(bytes.byteLength / 2)
    expect(unzippedSize(new Uint8Array(30))).toBeNull()
  })

  test("frozen panes", () => {
    expect(
      frozen('<pane xSplit="1" ySplit="2" topLeftCell="B3" state="frozen"/>')
    ).toEqual({ rows: 2, cols: 1 })
    expect(frozen('<pane xSplit="1200" ySplit="900" state="split"/>')).toEqual({
      rows: 0,
      cols: 0,
    })
    expect(frozen("<sheetView/>")).toEqual({ rows: 0, cols: 0 })
  })
})

describe("csv", () => {
  test("utf-8 with a byte order mark, quotes and a semicolon file", () => {
    const { info, chunks } = parseSheet(
      "csv",
      new TextEncoder().encode('\uFEFFname,amount\n"a, b","1,200"\n'),
      "list"
    )
    expect(info.sheets[0].name).toBe("list")
    expect(chunks[0][0]).toEqual([
      ["name", "amount"],
      ["a, b", ["1,200"]],
    ])
    const semi = parseSheet("csv", new TextEncoder().encode("a;b\n1;x\n"))
    expect(semi.chunks[0][0]).toEqual([
      ["a", "b"],
      [["1"], "x"],
    ])
  })

  test("big5", () => {
    // A name and a score column with one row, encoded in Big5.
    const big5 = new Uint8Array([
      0xa9, 0x6d, 0xa6, 0x57, 0x2c, 0xa4, 0xc0, 0xbc, 0xc6, 0x0a, 0xa4, 0xfd,
      0xa4, 0x70, 0xa9, 0xfa, 0x2c, 0x39, 0x35, 0x0a,
    ])
    expect(parseSheet("csv", big5).chunks[0][0]).toEqual([
      ["姓名", "分數"],
      ["王小明", ["95"]],
    ])
  })
})
