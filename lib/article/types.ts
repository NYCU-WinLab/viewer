// The shape of a paper read as an article, shared by the parser, the
// database row and the reader.

/** One block of a paper read as an article, in reading order. Text is the
 * OCR's markdown for one paragraph: inline math in $…$, **bold**, links,
 * citations like [3] and mentions like "Fig. 2" left as written. */
export type Block =
  | { id: string; kind: "heading"; page: number; level: number; text: string }
  | {
      id: string
      kind: "paragraph"
      page: number
      text: string
      /** Figures and tables it mentions ("fig:2", "tab:1"), first first. */
      mentions: string[]
    }
  | { id: string; kind: "equation"; page: number; tex: string }
  | {
      id: string
      kind: "figure"
      page: number
      /** "fig:2" or "tab:1", what paragraphs mention; null when the caption
       * has no number. */
      key: string | null
      caption: string
      /** Image files of this version's article, in order. */
      images: string[]
      /** A table, or text set as code, as the OCR wrote it. */
      table?: string
      code?: string
    }
  | { id: string; kind: "note"; page: number; text: string }
  | {
      id: string
      kind: "reference"
      page: number
      number: number
      text: string
    }

export type ArticleStatus = "reading" | "ready" | "failed"

export type TranslationStatus = "translating" | "ready" | "failed"

/** A term of the paper, its Chinese name, and a short gloss. */
export type Glossary = { term: string; zh: string; note: string }[]
