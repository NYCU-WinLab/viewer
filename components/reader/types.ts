import type { listAnnotations } from "@/lib/actions/annotations"

export type Tool = "highlight" | "box" | "pen"

export type AnyMark = Awaited<ReturnType<typeof listAnnotations.run>>[number]

/** A mark on a PDF page: rects or a pen stroke. */
export type Mark = AnyMark & {
  geometry: Exclude<AnyMark["geometry"], { text: unknown }>
}

/** A mark on words of the article view. */
export type TextMark = AnyMark & {
  geometry: Extract<AnyMark["geometry"], { text: unknown }>
}

export const isTextMark = (mark: AnyMark): mark is TextMark =>
  "text" in mark.geometry

export const isPageMark = (mark: AnyMark): mark is Mark =>
  !("text" in mark.geometry)
export type Comment = AnyMark["comments"][number]

/** What the pointer does: read and select text, or one of the marking
 * tools. */
export type Mode = "read" | Tool

/** A mark drawn on the page and not saved yet. */
export type Draft = {
  tool: Tool
  page: number
  geometry: AnyMark["geometry"]
  quote?: { exact: string; prefix: string; suffix: string }
}
