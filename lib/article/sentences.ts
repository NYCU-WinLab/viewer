// A paragraph cut into sentences, so the article can show each English
// sentence with its Chinese right below it. The cut is a function of the
// text alone: the translation and the reader both call it, and the ids of
// the pieces ("b12.0", "b12.1", ...) key the stored Chinese.

import type { Block } from "./types"

/** Words that end in a period without ending the sentence. */
const ABBREVIATIONS = new Set([
  "al",
  "alg",
  "app",
  "appx",
  "approx",
  "cf",
  "ch",
  "chap",
  "cor",
  "def",
  "e.g",
  "eq",
  "eqn",
  "eqs",
  "ex",
  "fig",
  "figs",
  "i.e",
  "no",
  "nos",
  "pp",
  "prop",
  "ref",
  "refs",
  "resp",
  "sec",
  "secs",
  "sect",
  "tab",
  "thm",
  "vol",
  "vs",
])

/** The sentences of a paragraph's markdown, each with the spaces after it,
 * so they join back into the text exactly. Never cuts inside $math$,
 * **bold**, <sup> or <sub>, brackets or parentheses. */
export function sentencesOf(text: string): string[] {
  const out: string[] = []
  let start = 0
  let math = false
  let bold = false
  let depth = 0
  let tag = false
  for (let i = 0; i < text.length; i++) {
    const char = text[i]
    if (char === "\\") {
      i++
      continue
    }
    if (char === "$") {
      math = !math
      continue
    }
    if (math) continue
    if (char === "*" && text[i + 1] === "*") {
      bold = !bold
      i++
      continue
    }
    // A tag inside a link's text stays literal, as Inline shows it.
    const open = depth ? null : /^<(\/?)(sup|sub)>/i.exec(text.slice(i, i + 6))
    if (open) {
      tag = !open[1]
      i += open[0].length - 1
      continue
    }
    if (char === "(" || char === "[") depth++
    else if ((char === ")" || char === "]") && depth > 0) depth--
    if (bold || tag || depth > 0 || !".!?".includes(char)) continue
    // The sentence may close a quote after its stop.
    let end = i + 1
    while (end < text.length && "\"'”’".includes(text[end])) end++
    let next = end
    while (next < text.length && /\s/.test(text[next])) next++
    if (next === end || next === text.length) continue
    if (!/[A-Z0-9“"*]/.test(text[next])) continue
    if (char === ".") {
      const word = /([A-Za-z.]+)$/.exec(text.slice(start, i))?.[1] ?? ""
      if (ABBREVIATIONS.has(word.toLowerCase())) continue
      // An initial, as in "J. Smith".
      if (/^[A-Z]$/.test(word)) continue
    }
    out.push(text.slice(start, next))
    start = next
    i = next - 1
  }
  out.push(text.slice(start))
  return out.filter((sentence) => sentence.length)
}

/** Whether a block is shown sentence by sentence. */
export const bySentence = (block: Block) =>
  block.kind === "paragraph" || block.kind === "note"

/** The blocks that get translated: all before the references. */
export function translatedBlocks(blocks: Block[]) {
  const end = blocks.findIndex(
    (block) =>
      block.kind === "heading" &&
      /^(?:[\dIVX.]+\s+)?(references|bibliography)$/i.test(block.text)
  )
  return end < 0 ? blocks : blocks.slice(0, end)
}

/** What of a block gets translated, each piece with the id its Chinese is
 * stored under: a sentence of a paragraph or a note, a heading, a caption.
 * References stay in English. */
export function piecesOf(block: Block): { id: string; text: string }[] {
  if (bySentence(block) && "text" in block)
    return sentencesOf(block.text).map((text, i) => ({
      id: `${block.id}.${i}`,
      text,
    }))
  if (block.kind === "heading") return [{ id: block.id, text: block.text }]
  if (block.kind === "figure" && block.caption)
    return [{ id: block.id, text: block.caption }]
  return []
}
