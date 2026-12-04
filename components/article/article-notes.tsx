"use client"

import { useRouter } from "next/navigation"
import * as React from "react"
import { toast } from "sonner"

import { mark as saveMark } from "@/app/actions"
import {
  type Picked,
  SelectionActions,
} from "@/components/reader/selection-actions"
import { StickyNote } from "@/components/reader/sticky-note"
import type { Draft, TextMark } from "@/components/reader/types"
import { cn } from "@/lib/utils"

type Lang = "en" | "zh"

/** The marks of the article and the one whose note is open, for the
 * paragraphs that draw them. */
const NotesContext = React.createContext<{
  marks: TextMark[]
  selected: string | null
}>({ marks: [], selected: null })

/** Where a character offset into an element's text falls: a text node and
 * an offset in it. */
function pointAt(element: Element, offset: number): [Node, number] | null {
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
  let left = offset
  let last: Text | null = null
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const length = (node as Text).length
    if (left <= length) return [node, left]
    left -= length
    last = node as Text
  }
  return last ? [last, last.length] : null
}

/** The character offset into an element's text of a point in it. */
function offsetOf(element: Element, node: Node, offset: number) {
  const range = document.createRange()
  range.selectNodeContents(element)
  range.setEnd(node, offset)
  return range.toString().length
}

/** The pieces a block's text in one language is drawn in (a sentence
 * each), in reading order. Offsets of a mark count through all of them. */
const piecesOf = (key: string) => [
  ...document.querySelectorAll(`[data-text="${key}"]`),
]

/** Where a piece starts in its block's text. */
function baseOf(element: Element) {
  let base = 0
  for (const piece of piecesOf(element.getAttribute("data-text")!)) {
    if (piece === element) return base
    base += piece.textContent?.length ?? 0
  }
  return base
}

/** The whole text of a block in one language. */
const textOf = (key: string) =>
  piecesOf(key)
    .map((piece) => piece.textContent ?? "")
    .join("")

/** The boxes of a span of an element's text, in pixels from its top left. */
function boxesOf(element: Element, start: number, end: number) {
  const from = pointAt(element, start)
  const to = pointAt(element, end)
  if (!from || !to) return []
  const range = document.createRange()
  range.setStart(...from)
  range.setEnd(...to)
  const origin = element.getBoundingClientRect()
  return [...range.getClientRects()]
    .filter((rect) => rect.width > 1 && rect.height > 1)
    .map((rect) => ({
      left: rect.left - origin.left,
      top: rect.top - origin.top,
      width: rect.width,
      height: rect.height,
    }))
}

/** Words of one block in one language (a sentence of it), with the marks
 * on them drawn behind the text. Selecting words in it offers a sticky
 * note. */
export function MarkedText({
  block,
  page,
  lang,
  className,
  children,
}: {
  block: string
  page: number
  lang: Lang
  className?: string
  children: React.ReactNode
}) {
  const { marks, selected } = React.useContext(NotesContext)
  const own = React.useMemo(
    () =>
      marks.filter(
        (m) => m.geometry.text.block === block && m.geometry.text.lang === lang
      ),
    [marks, block, lang]
  )
  const ref = React.useRef<HTMLParagraphElement>(null)
  const [boxes, setBoxes] = React.useState<
    { id: string; last: boolean; boxes: ReturnType<typeof boxesOf> }[]
  >([])
  React.useLayoutEffect(() => {
    const element = ref.current
    if (!element || !own.length) return setBoxes([])
    const draw = () => {
      const base = baseOf(element)
      const length = element.textContent?.length ?? 0
      setBoxes(
        own
          .filter(
            ({ geometry: { text } }) =>
              text.start < base + length && text.end > base
          )
          .map((mark) => ({
            id: mark.id,
            // The note hangs beside the piece where the mark ends.
            last: mark.geometry.text.end <= base + length,
            boxes: boxesOf(
              element,
              Math.max(0, mark.geometry.text.start - base),
              Math.min(length, mark.geometry.text.end - base)
            ),
          }))
      )
    }
    draw()
    const observer = new ResizeObserver(draw)
    observer.observe(element)
    return () => observer.disconnect()
  }, [own])
  return (
    <p
      ref={ref}
      data-text={`${block}:${lang}`}
      data-block-page={page}
      lang={lang === "zh" ? "zh-Hant" : "en"}
      className={cn("relative isolate break-words", className)}
    >
      {children}
      {boxes.flatMap((mark) =>
        mark.boxes.map((box, index) => (
          <span
            key={`${mark.id}-${index}`}
            aria-hidden
            // The note hangs beside the last line of the mark.
            data-mark={
              mark.last && index === mark.boxes.length - 1 ? mark.id : undefined
            }
            ref={place(box)}
            className={cn(
              "pointer-events-none absolute text-box -z-10 bg-marker",
              selected === mark.id && "ring-2 ring-marker ring-offset-2"
            )}
          />
        ))
      )}
    </p>
  )
}

/** Puts a box where it belongs, through CSS variables. */
const place =
  (box: ReturnType<typeof boxesOf>[number]) =>
  (element: HTMLElement | null) => {
    if (!element) return
    for (const [name, value] of Object.entries(box))
      element.style.setProperty(`--${name}`, `${value}px`)
  }

const inside = (target: EventTarget | null) =>
  target instanceof Element &&
  !!target.closest("[data-selection-actions], [data-slot=popover-content]")

const caretAt = (x: number, y: number): [Node, number] | null => {
  const position = document.caretPositionFromPoint?.(x, y)
  if (position) return [position.offsetNode, position.offset]
  const range = document.caretRangeFromPoint?.(x, y)
  return range ? [range.startContainer, range.startOffset] : null
}

/** What Claude is shown of a mark in the article: its paragraph, in both
 * languages. */
const contextOf = (mark: TextMark) =>
  (["en", "zh"] as const)
    .map((lang) => textOf(`${mark.geometry.text.block}:${lang}`))
    .filter(Boolean)
    .join("\n\n")
    .slice(0, 6000)

/** Sticky notes on words of the article: selecting words shows the same
 * buttons as on a PDF page (note, translate, explain); a click on a marked
 * word opens its note. Wraps the article so its paragraphs draw the marks. */
export function ArticleNotes({
  documentId,
  version,
  marks,
  canComment,
  canManage,
  canAsk,
  people,
  selected,
  onSelect,
  children,
}: {
  documentId: string
  version: number
  marks: TextMark[]
  canComment: boolean
  canManage: boolean
  canAsk: boolean
  people: string[]
  /** The mark whose note is open; the list beside the article sets it too. */
  selected: string | null
  onSelect: (id: string | null) => void
  children: React.ReactNode
}) {
  const router = useRouter()
  const [picked, setPicked] = React.useState<
    (Picked & { container: Element; draft: Draft }) | null
  >(null)

  // A press anywhere but the buttons hides them.
  React.useEffect(() => {
    const onDown = (event: PointerEvent) => {
      if (!inside(event.target)) setPicked(null)
    }
    document.addEventListener("pointerdown", onDown)
    return () => document.removeEventListener("pointerdown", onDown)
  }, [])

  React.useEffect(() => {
    const onUp = (event: PointerEvent) => {
      if (inside(event.target)) return
      const selection = window.getSelection()
      if (!selection?.rangeCount) return
      const range = selection.getRangeAt(0)
      const node = range.startContainer
      const element = (
        node instanceof Element ? node : node.parentElement
      )?.closest("[data-text]")
      if (selection.isCollapsed) {
        // A click: the mark under the pointer, the shortest when they
        // overlap.
        const target =
          event.target instanceof Element
            ? event.target.closest("[data-text]")
            : null
        const caret = target && caretAt(event.clientX, event.clientY)
        if (!target || !caret || !target.contains(caret[0])) return
        // Only marks on the clicked sentence: its end is not the next
        // one's start.
        const base = baseOf(target)
        const length = target.textContent?.length ?? 0
        const at = base + offsetOf(target, ...caret)
        const [block, lang] = target.getAttribute("data-text")!.split(":")
        const hit = marks
          .filter(({ geometry: { text } }) => {
            return (
              text.block === block &&
              text.lang === lang &&
              text.start < base + length &&
              text.end > base &&
              text.start <= at &&
              at < text.end
            )
          })
          .sort(
            (a, b) =>
              a.geometry.text.end -
              a.geometry.text.start -
              (b.geometry.text.end - b.geometry.text.start)
          )[0]
        if (hit) onSelect(hit.id)
        return
      }
      if (!element) return
      // One mark stays in one block and language: a selection running on
      // into another is cut at the end of the sentence it starts in.
      const key = element.getAttribute("data-text")!
      const endNode = range.endContainer
      const endPiece = (
        endNode instanceof Element ? endNode : endNode.parentElement
      )?.closest("[data-text]")
      const until =
        endPiece?.getAttribute("data-text") === key ? endPiece : element
      if (until === element && !element.contains(range.endContainer))
        range.setEnd(element, element.childNodes.length)
      const all = textOf(key)
      const start =
        baseOf(element) +
        offsetOf(element, range.startContainer, range.startOffset)
      const end =
        baseOf(until) + offsetOf(until, range.endContainer, range.endOffset)
      const exact = all.slice(start, end)
      if (!exact.trim()) return
      const [block, lang] = key.split(":") as [string, Lang]
      const page = Number(element.getAttribute("data-block-page")) || 1
      // The buttons sit by the end of the selection.
      const box = until.getBoundingClientRect()
      const last = [...range.getClientRects()].at(-1)
      if (!last) return
      setPicked({
        page,
        x: Math.min(1, Math.max(0, (last.right - box.left) / box.width)),
        y: Math.min(1, Math.max(0, (last.bottom - box.top) / box.height)),
        text: exact.replace(/\s+/g, " ").trim().slice(0, 2000),
        context: all.slice(Math.max(0, start - 800), end + 800),
        container: until,
        draft: {
          tool: "highlight",
          page,
          geometry: { text: { block, lang, start, end } },
          quote: {
            exact: exact.slice(0, 5000),
            prefix: all.slice(Math.max(0, start - 32), start),
            suffix: all.slice(end, end + 32),
          },
        },
      })
    }
    document.addEventListener("pointerup", onUp)
    return () => document.removeEventListener("pointerup", onUp)
  }, [marks, onSelect])

  /** Saves the selection as a mark, with a first note when given. */
  const save = async (body?: string) => {
    if (!picked) return
    const result = await saveMark({
      id: documentId,
      version,
      ...picked.draft,
      comment: body,
    })
    if (!result.data) return void toast.error(result.error ?? "標記失敗")
    window.getSelection()?.removeAllRanges()
    setPicked(null)
    onSelect(result.data.id)
    router.refresh()
  }

  // The note sits beside its mark; look for the mark until it is drawn (a
  // new one appears after the refresh that brings it).
  const [anchor, setAnchor] = React.useState<{
    id: string
    element: Element
  } | null>(null)
  React.useEffect(() => {
    if (!selected) return
    const timer = setInterval(() => {
      const element = document.querySelector(`[data-mark="${selected}"]`)
      if (element) {
        setAnchor({ id: selected, element })
        clearInterval(timer)
      }
    }, 50)
    return () => clearInterval(timer)
  }, [selected, marks])
  const open = marks.find((m) => m.id === selected) ?? null

  return (
    <NotesContext value={{ marks, selected }}>
      {children}
      {picked && (
        <SelectionActions
          key={`${picked.x} ${picked.y} ${picked.text}`}
          documentId={documentId}
          picked={picked}
          container={picked.container}
          onNote={canComment ? () => save() : undefined}
          onKeep={canComment ? (body) => save(body) : undefined}
          canAsk={canAsk}
        />
      )}
      {open && anchor?.id === open.id && (
        <StickyNote
          key={open.id}
          mark={open}
          anchor={anchor.element}
          canComment={canComment}
          canManage={canManage}
          onClose={() => onSelect(null)}
          onChanged={() => router.refresh()}
          ask={canAsk ? () => ({ context: contextOf(open) }) : undefined}
          people={people}
        />
      )}
    </NotesContext>
  )
}

/** Scrolls to a mark's words and opens its note. */
export function focusMark(mark: TextMark) {
  const { block, lang, start } = mark.geometry.text
  let base = 0
  const pieces = piecesOf(`${block}:${lang}`)
  const piece =
    pieces.find((piece) => {
      base += piece.textContent?.length ?? 0
      return start < base
    }) ?? pieces[0]
  piece?.scrollIntoView({ behavior: "smooth", block: "center" })
}
