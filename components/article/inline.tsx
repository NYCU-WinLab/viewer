"use client"

import katex from "katex"
import * as React from "react"

import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover"
import type { Block } from "@/lib/article/types"

export type Figure = Extract<Block, { kind: "figure" }>

/** What a paragraph's citations and mentions point at. */
export type Lookup = {
  references: Map<number, string>
  figures: Map<string, Figure>
  /** Draws a figure small, for a preview. */
  preview: (figure: Figure) => React.ReactNode
}

/** LaTeX as KaTeX HTML; the source itself when KaTeX cannot read it.
 * KaTeX escapes what it draws and runs no links or commands (trust off). */
export function Tex({ tex, display }: { tex: string; display?: boolean }) {
  const html = React.useMemo(() => {
    try {
      return katex.renderToString(tex, {
        displayMode: display,
        throwOnError: true,
        trust: false,
        // OCR text is untrusted: no huge rules or spaces, no macro bombs.
        maxSize: 10,
        maxExpand: 1000,
        strict: "ignore",
        output: "htmlAndMathml",
      })
    } catch {
      return null
    }
  }, [tex, display])
  if (html === null) return <code className="font-mono">{tex}</code>
  return (
    <span
      className={display ? "block overflow-x-auto py-2" : undefined}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  )
}

// One pass over a paragraph's text: inline math, bold, links, <sup> and
// <sub>, citations ([3], [6, 3], [2]-[4]) and mentions of figures and
// tables. Everything else is plain text; nothing is read as HTML.
const token =
  /\$([^$]+?)\$|\*\*(.+?)\*\*|\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)|<(sup|sub)>(.*?)<\/\5>|\[(\d+(?:\s*[,\u2013-]\s*\d+)*)\]|\b((?:fig(?:ure)?s?\.?|tables?)\s*(?:[IVXLC]+|\d+))\b/gi

const romanValue = (text: string) => {
  const values: Record<string, number> = { I: 1, V: 5, X: 10, L: 50, C: 100 }
  const letters = text.toUpperCase()
  let total = 0
  for (let i = 0; i < letters.length; i++) {
    const value = values[letters[i]]
    total += value < (values[letters[i + 1]] ?? 0) ? -value : value
  }
  return total
}

/** A reference number: a whole number a reference list could hold. */
const isNumber = (n: number) => Number.isInteger(n) && n > 0 && n < 100_000

function citationNumbers(text: string) {
  const out: number[] = []
  for (const part of text.split(",")) {
    const [from, to, ...rest] = part
      .split(/[\u2013-]/)
      .map((n) => Number(n.trim()))
    if (!isNumber(from)) continue
    const span = isNumber(to) && !rest.length ? to - from : 0
    // A long or backward range is likelier an OCR slip: keep its start.
    if (span <= 0 || span >= 30) out.push(from)
    else for (let k = 0; k <= span; k++) out.push(from + k)
  }
  return out
}

const unescape = (text: string) => text.replace(/\\([_*#$&%{}[\]])/g, "$1")

export function Inline({
  text,
  lookup,
  plain,
}: {
  text: string
  lookup?: Lookup
  /** Inside a link: links, citations and mentions stay plain text. */
  plain?: boolean
}): React.ReactNode {
  const parts: React.ReactNode[] = []
  let last = 0
  let key = 0
  for (const match of text.matchAll(token)) {
    const at = match.index
    if (at > last) parts.push(unescape(text.slice(last, at)))
    last = at + match[0].length
    const k = key++
    if (match[1] !== undefined) parts.push(<Tex key={k} tex={match[1]} />)
    else if (match[2] !== undefined)
      parts.push(
        <strong key={k} className="font-medium">
          <Inline text={match[2]} lookup={lookup} plain={plain} />
        </strong>
      )
    else if (match[4] !== undefined && plain) parts.push(unescape(match[3]))
    else if (match[4] !== undefined)
      parts.push(
        <a
          key={k}
          href={match[4]}
          target="_blank"
          rel="noreferrer noopener"
          className="break-all underline underline-offset-4"
        >
          {unescape(match[3])}
        </a>
      )
    else if (match[5] !== undefined) {
      const Tag = match[5].toLowerCase() as "sup" | "sub"
      parts.push(<Tag key={k}>{unescape(match[6])}</Tag>)
    } else if (match[7] !== undefined) {
      const numbers = citationNumbers(match[7])
      const found = plain
        ? []
        : numbers.filter((n) => lookup?.references.has(n))
      parts.push(
        found.length ? (
          <Citation key={k} label={match[0]} numbers={found} lookup={lookup!} />
        ) : (
          match[0]
        )
      )
    } else if (match[8] !== undefined) {
      const words = match[8].match(/^(\D+?)\s*([IVXLC]+|\d+)$/i)
      // Roman numerals count only in capitals: "figure i" is not Fig. 1.
      const number = !words
        ? 0
        : /^\d+$/.test(words[2])
          ? Number(words[2])
          : /^[IVXLC]+$/.test(words[2])
            ? romanValue(words[2])
            : 0
      const figure = lookup?.figures.get(
        `${/^t/i.test(match[8]) ? "tab" : "fig"}:${number}`
      )
      parts.push(
        figure ? (
          <Preview key={k} label={match[8]}>
            {lookup!.preview(figure)}
          </Preview>
        ) : (
          match[8]
        )
      )
    }
  }
  if (last < text.length) parts.push(unescape(text.slice(last)))
  return parts
}

/** A word that opens a small card on hover or tap. */
function Preview({
  label,
  children,
}: {
  label: string
  children: React.ReactNode
}) {
  return (
    <Popover>
      <PopoverTrigger
        openOnHover
        delay={300}
        render={
          <button
            type="button"
            className="cursor-pointer text-primary underline decoration-dotted underline-offset-4"
          />
        }
      >
        {label}
      </PopoverTrigger>
      <PopoverContent className="w-96 max-w-(--available-width) gap-2 p-3">
        {children}
      </PopoverContent>
    </Popover>
  )
}

function Citation({
  label,
  numbers,
  lookup,
}: {
  label: string
  numbers: number[]
  lookup: Lookup
}) {
  return (
    <Preview label={label}>
      <ol className="flex flex-col gap-2">
        {numbers.map((n) => (
          <li key={n} className="flex gap-2">
            <span className="text-muted-foreground">[{n}]</span>
            <span className="min-w-0 break-words">
              <Inline text={lookup.references.get(n) ?? ""} />
            </span>
          </li>
        ))}
      </ol>
    </Preview>
  )
}
