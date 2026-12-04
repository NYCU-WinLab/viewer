// Turns the OCR's markdown pages of a paper into blocks to read as an
// article: headings with levels, whole paragraphs (joined again where a
// column, a page or a figure cut them), figures and tables with their
// captions and images, equations, footnotes and references. Pure, so it is
// tested without the service.
import type { Block } from "@/lib/article/types"

export type ArticleImage = { name: string; body: Uint8Array; type: string }

type Raw =
  | { kind: "text"; page: number; text: string }
  | { kind: "heading"; page: number; text: string; marked: boolean }
  | { kind: "image"; page: number; data: string[] }
  | { kind: "table"; page: number; table: string }
  | { kind: "code"; page: number; code: string }
  | { kind: "equation"; page: number; tex: string }
  | { kind: "note"; page: number; text: string }

const roman: Record<string, number> = { I: 1, V: 5, X: 10, L: 50, C: 100 }

/** "IV" as 4, "12" as 12; NaN when it is neither. */
export function numberOf(text: string) {
  if (/^\d+$/.test(text)) return Number(text)
  const letters = text.toUpperCase()
  if (!/^[IVXLC]+$/.test(letters)) return NaN
  let total = 0
  for (let i = 0; i < letters.length; i++) {
    const value = roman[letters[i]]
    const next = roman[letters[i + 1]] ?? 0
    total += value < next ? -value : value
  }
  return total
}

const caption =
  /^(?:\*\*)?(fig(?:ure)?s?\.?|table)\s*([IVXLC]+|\d+)\s*(?:\*\*)?\s*(?:[:|]|[.\u2014-](?:\s|\*|$))/i

/** "fig:2" for a caption that starts "Fig. 2:", "tab:4" for "TABLE IV.". */
export function captionKey(text: string) {
  const found = text.match(caption)
  if (!found) return null
  const number = numberOf(found[2])
  if (!number) return null
  return `${/^t/i.test(found[1]) ? "tab" : "fig"}:${number}`
}

/** The figures and tables a paragraph mentions, in order, each once:
 * "Fig. 3(a) and 3(b)", "Figures 2 and 4", "Table II", "Tables 1-3". */
export function mentionsOf(text: string) {
  const found: string[] = []
  const pattern =
    /\b(fig(?:ure)?s?\.?|tables?)\s*((?:[IVXLC]+|\d+)\b(?:\s*\([a-z]\))?(?:\s*(?:,|and|&|-|\u2013|to)\s*(?:[IVXLC]+|\d+)\b(?:\s*\([a-z]\))?)*)/gi
  for (const match of text.matchAll(pattern)) {
    const kind = /^t/i.test(match[1]) ? "tab" : "fig"
    const numbers = match[2].match(/[IVXLC]+|\d+/g) ?? []
    const range = /[-\u2013]|to/.test(match[2]) && numbers.length === 2
    const values = numbers.map(numberOf).filter((n) => n > 0 && n < 200)
    const list =
      range && values.length === 2 && values[1] - values[0] < 20
        ? Array.from(
            { length: values[1] - values[0] + 1 },
            (_, i) => values[0] + i
          )
        : values
    for (const value of list) {
      const key = `${kind}:${value}`
      if (!found.includes(key)) found.push(key)
    }
  }
  return found
}

/** The level a numbered heading sits at: "3" and "IV." are 1, "3.2" and
 * "B." are 2, "3.2.1" is 3. Null when it carries no number. */
function numbering(text: string) {
  const plain = text.replace(/\*\*/g, "")
  const arabic = plain.match(/^(\d+(?:\.\d+)*)\.?\s+\S/)
  if (arabic) return arabic[1].split(".").length
  if (/^[IVX]+\.\s+\S/.test(plain)) return 1
  if (/^[A-H]\.\s+\S/.test(plain)) return 2
  return null
}

/** A line the OCR left unmarked that is still a heading: short, numbered,
 * and not a sentence. */
function looksLikeHeading(text: string) {
  return (
    !text.includes("\n") &&
    text.length < 90 &&
    numbering(text) !== null &&
    !/[.,;:]$/.test(text) &&
    !/^\d+(\.\d+)?\s*(%|ms|s|x|GB|MB)\b/i.test(text)
  )
}

/** Splits one page into raw chunks: fenced code and $$ math stay whole. */
function chunks(markdown: string, page: number): Raw[] {
  const out: Raw[] = []
  const lines = markdown.replace(/\r/g, "").split("\n")
  let buffer: string[] = []
  const flush = () => {
    const text = buffer.join("\n").trim()
    buffer = []
    if (text) out.push(...classify(text, page))
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const fence = line.match(/^\s*(```|\$\$)/)
    if (fence) {
      flush()
      const close = fence[1]
      // After ``` comes the language, which is dropped; after $$ comes the
      // equation's first line, which is kept.
      const first = line.replace(/^\s*(```|\$\$)/, "")
      const body: string[] = close === "$$" ? [] : [""]
      let end = close === "$$" ? first.indexOf("$$") : -1
      if (end >= 0) {
        // "$$ x $$" on one line closes itself.
        out.push({ kind: "equation", page, tex: first.slice(0, end).trim() })
        const after = first.slice(end + 2).trim()
        if (after) buffer.push(after)
        continue
      }
      if (close === "$$") body.push(first)
      i++
      for (; i < lines.length; i++) {
        end = close === "$$" ? lines[i].indexOf("$$") : -1
        if (close === "```" ? lines[i].trim().startsWith(close) : end >= 0)
          break
        body.push(lines[i])
      }
      let after = ""
      if (end >= 0) {
        body.push(lines[i].slice(0, end))
        after = lines[i].slice(end + 2).trim()
      }
      // trimEnd, not /\s+$/: that pattern restarts at every space of a long run.
      const content = body.join("\n").replace(/^\n+/, "").trimEnd()
      if (close === "```") out.push({ kind: "code", page, code: content })
      else out.push({ kind: "equation", page, tex: content.trim() })
      if (after) buffer.push(after)
      continue
    }
    if (!line.trim()) flush()
    else buffer.push(line)
  }
  flush()
  return out
}

/** The longest chunk of one page read as text or a table. The tag
 * patterns below slow down on a long run of tags, and no real paragraph
 * or table is this long. */
const MAX_CHUNK = 50_000

function classify(text: string, page: number): Raw[] {
  // These run on the whole chunk, since a figure's data URL is longer than
  // MAX_CHUNK. Each class stops at the character that starts the next match
  // ("[", "(", "<"), so a long run of "![" or "<p" stays linear.
  const images = [
    ...text.matchAll(
      /!\[[^\[\]\n]*\]\((data:image\/[a-z]+;base64,[^()\s]+)\)/g
    ),
  ].map((m) => m[1])
  const rest = text
    .replace(/!\[[^\[\]\n]*\]\([^()\n]*\)/g, "")
    .replace(/<\/?(?:div|p|br)\b[^<>]*>/g, "")
    .trim()
  if (images.length) {
    const out: Raw[] = [{ kind: "image", page, data: images }]
    if (rest) out.push(...classify(rest, page))
    return out
  }
  if (text.length > MAX_CHUNK) text = text.slice(0, MAX_CHUNK)
  if (/<table[\s>]/i.test(text))
    return [{ kind: "table", page, table: htmlTable(text) }]
  if (
    /^\|.*\|\s*$/m.test(text) &&
    text.split("\n").every((l) => /^\s*\|/.test(l))
  )
    return [{ kind: "table", page, table: text }]
  if (/page[_-]footnote|^<small>/i.test(text))
    return [{ kind: "note", page, text: stripTags(text) }]
  const heading = text.match(/^(#{1,6})\s+(.+)$/)
  if (heading && !text.includes("\n"))
    return [{ kind: "heading", page, text: heading[2].trim(), marked: true }]
  if (looksLikeHeading(text))
    return [{ kind: "heading", page, text, marked: false }]
  return [{ kind: "text", page, text: stripTags(text).replace(/\n+/g, " ") }]
}

/** Keeps <sup> and <sub>, which carry meaning; drops every other tag. */
/** Drops HTML tags but sup and sub; inline $math$ is left as it is, so
 * "$x < y$ and $z > w$" stays. */
function stripTags(text: string) {
  return text
    .split(/(\$[^$]+\$)/)
    .map((part, i) =>
      i % 2
        ? part
        : part.replace(
            /<(?!\/?(?:sup|sub)>)\/?[a-z][a-z0-9-]*(?:\s[^<>]*)?\/?>/gi,
            ""
          )
    )
    .join("")
    .replace(/&nbsp;/g, " ")
    .trim()
}

/** An HTML table as markdown rows; cells lose their spans. */
function htmlTable(html: string) {
  const rows = [...html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)].map((row) =>
    [...row[1].matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)].map((cell) =>
      stripTags(cell[1]).replace(/\|/g, "\\|").replace(/\s+/g, " ")
    )
  )
  if (!rows.length) return stripTags(html)
  const width = Math.max(...rows.map((r) => r.length))
  const line = (cells: string[]) =>
    `| ${Array.from({ length: width }, (_, i) => cells[i] ?? "").join(" | ")} |`
  return [
    line(rows[0]),
    line(Array(width).fill("---")),
    ...rows.slice(1).map(line),
  ].join("\n")
}

/** Decodes a data: URL image; null unless it really is a JPEG or a PNG. */
function decodeImage(data: string) {
  const found = data.match(/^data:image\/[a-z]+;base64,([A-Za-z0-9+/=]+)$/)
  if (!found) return null
  const body = new Uint8Array(Buffer.from(found[1], "base64"))
  if (body[0] === 0xff && body[1] === 0xd8 && body[2] === 0xff)
    return { body, type: "image/jpeg", extension: "jpg" }
  if (
    body[0] === 0x89 &&
    body[1] === 0x50 &&
    body[2] === 0x4e &&
    body[3] === 0x47
  )
    return { body, type: "image/png", extension: "png" }
  return null
}

const ends = /[.!?:;]["'”’)\]]*$|\$$/

/** Words a figure's label seldom has but a sentence does. */
const sentenceWord =
  /\b(we|i|you|they|it|our|is|are|was|were|be|been|has|have|had|can|will|would|should|may|do|does|did|use[sd]?|measure[sd]?|show[sd]?|take[sd]?|run|runs|ran|compare[sd]?|report(?:ed|s)?)\b/i

/** Whether text picks up a sentence the previous paragraph left open. */
function continues(previous: string, text: string) {
  // Only the end matters; testing the whole paragraph on every join would
  // make a long run of joined chunks quadratic.
  const open = previous.trimEnd().slice(-200)
  if (ends.test(open) || /^[\u2022\-*]\s/.test(text)) return false
  // Mid-sentence on either side of the cut.
  return /^[a-z(,;]/.test(text.trim()) || /[a-z,]$/.test(open)
}

/**
 * The blocks of a paper from its OCR pages, and the image files its
 * figures show, named `<prefix>-<n>.<ext>`.
 */
export function parseArticle(
  pages: { index: number; markdown: string }[],
  prefix: string
): { blocks: Block[]; images: ArticleImage[] } {
  const raws = pages.flatMap((page) => chunks(page.markdown, page.index + 1))
  const images: ArticleImage[] = []
  const blocks: Block[] = []
  let next = 0
  const id = () => `b${next++}`
  const saveImages = (data: string[]) =>
    data.flatMap((item) => {
      const image = decodeImage(item)
      if (!image) return []
      const name = `${prefix}-${images.length + 1}.${image.extension}`
      images.push({ name, body: image.body, type: image.type })
      return [name]
    })

  const isMedia = (raw?: Raw) =>
    raw?.kind === "image" || raw?.kind === "table" || raw?.kind === "code"
  // A short line next to an image is a label drawn inside the figure, unless
  // it reads like the start of a sentence (it has a verb or a subject).
  const isLabel = (index: number) => {
    const raw = raws[index]
    return (
      raw?.kind === "text" &&
      raw.text.length < 60 &&
      !ends.test(raw.text) &&
      raw.text.split(/\s+/).length <= 4 &&
      !sentenceWord.test(raw.text) &&
      (raws[index - 1]?.kind === "image" || raws[index + 1]?.kind === "image")
    )
  }
  const used = new Set<number>()
  // Each caption takes the images, tables and code right before it (a
  // figure's caption sits below it), or else right after it (a table's
  // caption often sits above).
  const owner = new Map<number, number[]>()
  raws.forEach((raw, index) => {
    if (raw.kind !== "text" || !captionKey(raw.text)) return
    const before: number[] = []
    for (let j = index - 1; j >= 0 && !used.has(j); j--) {
      if (isMedia(raws[j]) || isLabel(j)) before.unshift(j)
      else break
    }
    const after: number[] = []
    for (let j = index + 1; j < raws.length && !used.has(j); j++) {
      if (isMedia(raws[j])) after.push(j)
      else break
    }
    const above = before.filter((j) => isMedia(raws[j]))
    // A table's caption usually sits above it, so it prefers the media after
    // it and leaves an earlier uncaptioned table alone; a figure's caption
    // sits below.
    const tableFirst = captionKey(raw.text)?.startsWith("tab:")
    const parts = tableFirst
      ? after.length
        ? after
        : above.length
          ? before
          : []
      : above.length
        ? before
        : after
    for (const j of parts) used.add(j)
    owner.set(index, parts)
  })

  let inReferences = false
  // The last block a paragraph may continue: figures and notes sit between
  // the two halves of a cut paragraph.
  let last: Block | undefined
  const joined = new Map<Block, string[]>()
  const push = (block: Block) => {
    blocks.push(block)
    if (block.kind !== "figure" && block.kind !== "note") last = block
  }
  raws.forEach((raw, index) => {
    if (used.has(index)) return
    const parts = owner.get(index)
    if (parts && raw.kind === "text") {
      const media = parts.map((j) => raws[j])
      push({
        id: id(),
        kind: "figure",
        page: raw.page,
        key: captionKey(raw.text),
        caption: raw.text.replace(/^\*\*(.+?)\*\*/, "$1"),
        images: saveImages(
          media.flatMap((m) => (m.kind === "image" ? m.data : []))
        ),
        table: media.flatMap((m) => (m.kind === "table" ? [m.table] : []))[0],
        code: media.flatMap((m) => (m.kind === "code" ? [m.code] : []))[0],
      })
      return
    }
    switch (raw.kind) {
      case "heading": {
        const text = raw.text.replace(/^\*\*(.+)\*\*$/, "$1").trim()
        inReferences = /^(references|bibliography|參考文獻)$/i.test(
          text.replace(/^[\dIVX.]+\s+/, "")
        )
        const level = numbering(text) ?? 1
        push({ id: id(), kind: "heading", page: raw.page, level, text })
        return
      }
      case "image":
      case "table":
      case "code": {
        const files = raw.kind === "image" ? saveImages(raw.data) : []
        if (raw.kind === "image" && !files.length) return
        push({
          id: id(),
          kind: "figure",
          page: raw.page,
          key: null,
          caption: "",
          images: files,
          table: raw.kind === "table" ? raw.table : undefined,
          code: raw.kind === "code" ? raw.code : undefined,
        })
        return
      }
      case "equation":
        push({
          id: id(),
          kind: "equation",
          page: raw.page,
          tex: raw.tex,
        })
        return
      case "note":
        if (raw.text)
          push({
            id: id(),
            kind: "note",
            page: raw.page,
            text: raw.text,
          })
        return
      case "text": {
        if (isLabel(index)) return
        const reference = raw.text.match(/^\[(\d+)\]\s*(.+)$/)
        if (inReferences && reference) {
          push({
            id: id(),
            kind: "reference",
            page: raw.page,
            number: Number(reference[1]),
            text: reference[2],
          })
          return
        }
        // Join a paragraph a column, a page or a float cut in two.
        // The pieces are joined once after the loop, so a long run of joins
        // stays linear.
        const previous = last
        const pieces =
          previous &&
          (previous.kind === "paragraph" || previous.kind === "reference")
            ? (joined.get(previous) ?? [previous.text])
            : undefined
        const end = pieces?.[pieces.length - 1]
        if (previous && pieces && end && continues(end, raw.text)) {
          // A word broken at the end of a line loses its hyphen.
          if (/[a-z]-$/.test(end)) {
            pieces[pieces.length - 1] = end.slice(0, -1)
            pieces.push(raw.text)
          } else pieces.push(` ${raw.text}`)
          joined.set(previous, pieces)
          return
        }
        push({
          id: id(),
          kind: "paragraph",
          page: raw.page,
          text: raw.text,
          mentions: [],
        })
      }
    }
  })
  for (const [block, pieces] of joined)
    if (block.kind === "paragraph" || block.kind === "reference")
      block.text = pieces.join("")
  // Mentions are read once a paragraph is whole, not on every join.
  for (const block of blocks)
    if (block.kind === "paragraph") block.mentions = mentionsOf(block.text)
  return { blocks, images }
}
