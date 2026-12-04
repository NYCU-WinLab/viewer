"use client"

import "katex/dist/katex.min.css"

import { BookAIcon, ListIcon, StickyNoteIcon } from "lucide-react"
import { useRouter } from "next/navigation"
import * as React from "react"
import { toast } from "sonner"

import { readAsArticle } from "@/app/actions"
import {
  ArticleNotes,
  MarkedText,
  focusMark,
} from "@/components/article/article-notes"
import {
  type Figure,
  Inline,
  type Lookup,
  Tex,
} from "@/components/article/inline"
import { ViewSwitch } from "@/components/article/view-switch"
import { NoteSummary } from "@/components/reader/note-summary"
import { MarkList } from "@/components/reader/reader"
import type { TextMark } from "@/components/reader/types"
import { Button } from "@/components/ui/button"
import {
  Toolbar,
  ToolbarPanel,
  ToolbarPanelContent,
  ToolbarPanelTrigger,
} from "@/components/ui/toolbar"
import type {
  ArticleStatus,
  Block,
  Glossary,
  TranslationStatus,
} from "@/lib/article/types"
import {
  piecesOf,
  sentencesOf,
  translatedBlocks,
} from "@/lib/article/sentences"
import { cn } from "@/lib/utils"

export type Article = {
  status: ArticleStatus
  pagesDone: number
  pages: number
  error: string | null
  blocks: Block[]
  /** Chinese by piece id (a sentence "b12.0", or a heading or caption
   * "b3"); filled section by section. */
  translations: Record<string, string>
  glossary: Glossary
  translationStatus: TranslationStatus | null
}

type Heading = Extract<Block, { kind: "heading" }>

// A paper read as an article: one column of text at a comfortable measure,
// each figure or table beside every paragraph that mentions it, citations
// and mentions that open a card on hover or tap, and an outline of the
// sections beside it. The first visit starts the reading (OCR), and the
// page follows its progress live.
export function ArticleReader({
  documentId,
  version,
  article,
  canStart,
  marks,
  canComment,
  canManage,
  canAsk,
  people,
  actions,
}: {
  documentId: string
  version: number
  article: Article | null
  /** May start the reading (members, not guests). */
  canStart: boolean
  /** The marks made on the article's words, with their sticky notes. */
  marks: TextMark[]
  canComment: boolean
  /** Edit access: may delete anyone's mark. */
  canManage: boolean
  /** Claude is set up. */
  canAsk: boolean
  /** Names of the others who can open the document, to mention. */
  people: string[]
  /** More buttons for the tool bar: versions, sharing. */
  actions?: React.ReactNode
}) {
  const router = useRouter()
  const [starting, setStarting] = React.useState(false)
  const start = React.useCallback(async () => {
    setStarting(true)
    const result = await readAsArticle({ id: documentId, version })
    setStarting(false)
    if (result.error) toast.error(result.error)
    router.refresh()
  }, [documentId, version, router])

  // Opening the article is asking for it: the first visit starts it.
  const asked = React.useRef(false)
  React.useEffect(() => {
    if (article || !canStart || asked.current) return
    asked.current = true
    start()
  }, [article, canStart, start])

  const blocks = React.useMemo(() => article?.blocks ?? [], [article])
  const headings = blocks.filter((b): b is Heading => b.kind === "heading")
  const [selected, setSelected] = React.useState<string | null>(null)
  const noted = marks.filter((m) => m.comments.length > 0)
  const pick = (mark: TextMark) => {
    focusMark(mark)
    setSelected(mark.id)
  }

  return (
    <div className="flex items-start gap-10 pb-24">
      {article?.status === "ready" && headings.length > 0 && (
        <nav
          aria-label="大綱"
          className="sticky top-24 hidden max-h-screen w-60 shrink-0 overflow-y-auto pb-32 xl:block"
        >
          <Outline headings={headings} />
        </nav>
      )}

      <div className="mx-auto w-full max-w-2xl min-w-0">
        {article?.status === "ready" ? (
          <>
            <Translation
              article={article}
              canStart={canStart}
              starting={starting}
              onRetry={start}
            />
            <ArticleNotes
              documentId={documentId}
              version={version}
              marks={marks}
              canComment={canComment}
              canManage={canManage}
              canAsk={canAsk}
              people={people}
              selected={selected}
              onSelect={setSelected}
            >
              <Body
                documentId={documentId}
                version={version}
                blocks={blocks}
                translations={article.translations}
              />
            </ArticleNotes>
          </>
        ) : (
          <Status
            article={article}
            canStart={canStart}
            starting={starting}
            onRetry={start}
          />
        )}
      </div>

      <div className="fixed inset-x-0 bottom-4 z-30 flex justify-center px-4">
        <Toolbar aria-label="工具" className="max-w-full overflow-x-auto">
          <ViewSwitch
            documentId={documentId}
            version={version}
            current="article"
          />
          {headings.length > 0 && (
            <ToolbarPanel>
              <ToolbarPanelTrigger
                render={
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label="大綱"
                    className="rounded-full xl:hidden"
                  />
                }
              >
                <ListIcon />
              </ToolbarPanelTrigger>
              <ToolbarPanelContent className="max-h-96 min-w-72">
                <Outline headings={headings} />
              </ToolbarPanelContent>
            </ToolbarPanel>
          )}
          {article && article.glossary.length > 0 && (
            <ToolbarPanel>
              <ToolbarPanelTrigger
                render={
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label="術語"
                    className="rounded-full"
                  />
                }
              >
                <BookAIcon />
              </ToolbarPanelTrigger>
              <ToolbarPanelContent className="max-h-96 min-w-80">
                <GlossaryList glossary={article.glossary} />
              </ToolbarPanelContent>
            </ToolbarPanel>
          )}
          {article?.status === "ready" && (
            <ToolbarPanel>
              <ToolbarPanelTrigger
                render={
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label="所有便利貼"
                    className="rounded-full"
                  />
                }
              >
                <StickyNoteIcon />
              </ToolbarPanelTrigger>
              <ToolbarPanelContent className="max-h-96 min-w-80 p-1">
                {canAsk && noted.length > 0 && (
                  <NoteSummary
                    documentId={documentId}
                    version={version}
                    marks={noted}
                    onPick={pick}
                  />
                )}
                <MarkList marks={noted} onPick={pick} />
              </ToolbarPanelContent>
            </ToolbarPanel>
          )}
          {actions}
        </Toolbar>
      </div>
    </div>
  )
}

function Status({
  article,
  canStart,
  starting,
  onRetry,
}: {
  article: Article | null
  canStart: boolean
  starting: boolean
  onRetry: () => void
}) {
  if (article?.status === "failed")
    return (
      <div className="flex flex-col items-center gap-4 py-24 text-center">
        <p className="text-destructive">{article.error ?? "轉換失敗"}</p>
        {canStart && (
          <Button variant="outline" onClick={onRetry} disabled={starting}>
            再試一次
          </Button>
        )}
      </div>
    )
  if (!article && !canStart)
    return (
      <p className="py-24 text-center text-muted-foreground">尚未轉為文章</p>
    )
  const progress =
    article && article.pages > 0
      ? article.pagesDone > 0
        ? `讀取中，${article.pagesDone} / ${article.pages} 頁`
        : `排隊中，共 ${article.pages} 頁`
      : "準備中"
  return (
    <p
      role="status"
      className="animate-pulse py-24 text-center text-muted-foreground"
    >
      {progress}
    </p>
  )
}

/** How far the translation is, while it runs or when part of it failed. */
function Translation({
  article,
  canStart,
  starting,
  onRetry,
}: {
  article: Article
  canStart: boolean
  starting: boolean
  onRetry: () => void
}) {
  const pieces = translatedBlocks(article.blocks).flatMap(piecesOf)
  const wanted = pieces.length
  const done = pieces.filter((piece) => article.translations[piece.id]).length
  if (article.translationStatus === "translating")
    return (
      <p
        role="status"
        className="mb-6 animate-pulse text-center text-muted-foreground"
      >
        翻譯中，{done} / {wanted} 句
      </p>
    )
  if (article.translationStatus === "failed")
    return (
      <div className="mb-6 flex items-center justify-center gap-3">
        <p className="text-destructive">有些句子沒翻譯成功</p>
        {canStart && (
          <Button variant="outline" onClick={onRetry} disabled={starting}>
            再試一次
          </Button>
        )}
      </div>
    )
  return null
}

/** The paper's terms and the Chinese name each one gets. */
function GlossaryList({ glossary }: { glossary: Glossary }) {
  return (
    <dl className="flex flex-col">
      {glossary.map((term) => (
        <div
          key={term.term}
          className="flex flex-col gap-1 rounded-control p-3"
        >
          <dt className="font-medium">
            {term.zh}
            <span className="font-normal text-muted-foreground">
              ，{term.term}
            </span>
          </dt>
          <dd className="text-muted-foreground">{term.note}</dd>
        </div>
      ))}
    </dl>
  )
}

/** Sections, indented by level; the one being read is marked. */
function Outline({ headings }: { headings: Heading[] }) {
  const [current, setCurrent] = React.useState<string | null>(null)
  React.useEffect(() => {
    const observer = new IntersectionObserver(
      () => {
        // The last heading above the middle of the screen.
        const above = headings.filter((h) => {
          const element = document.getElementById(h.id)
          return (
            element && element.getBoundingClientRect().top < innerHeight / 2
          )
        })
        setCurrent(above.at(-1)?.id ?? null)
      },
      { rootMargin: "0px 0px -50% 0px" }
    )
    for (const heading of headings) {
      const element = document.getElementById(heading.id)
      if (element) observer.observe(element)
    }
    return () => observer.disconnect()
  }, [headings])
  const top = Math.min(...headings.map((h) => h.level))
  return (
    <ol className="flex flex-col">
      {headings.map((heading) => (
        <li key={heading.id}>
          <a
            href={`#${heading.id}`}
            aria-current={current === heading.id ? "location" : undefined}
            className={cn(
              "block rounded-control px-3 py-1.5 text-muted-foreground hover:bg-muted hover:text-foreground aria-[current]:text-foreground",
              heading.level - top === 1 && "pl-6",
              heading.level - top >= 2 && "pl-9"
            )}
          >
            <Inline text={heading.text} plain />
          </a>
        </li>
      ))}
    </ol>
  )
}

function Body({
  documentId,
  version,
  blocks,
  translations,
}: {
  documentId: string
  version: number
  blocks: Block[]
  translations: Record<string, string>
}) {
  const src = (name: string) =>
    `/files/${documentId}/${version}/figures/${name}`
  const figures = new Map<string, Figure>()
  const references = new Map<number, string>()
  const mentioned = new Set<string>()
  for (const block of blocks) {
    if (block.kind === "figure" && block.key && !figures.has(block.key))
      figures.set(block.key, block)
    if (block.kind === "reference") references.set(block.number, block.text)
    if (block.kind === "paragraph")
      for (const key of block.mentions) mentioned.add(key)
  }
  const lookup: Lookup = {
    references,
    figures,
    preview: (figure) => (
      <FigureView
        figure={figure}
        src={src}
        zh={translations[figure.id]}
        compact
      />
    ),
  }
  /** A paragraph or a note, one English sentence at a time with its
   * Chinese right below; the English turns light once the Chinese is
   * there, so the Chinese reads first. */
  const sentences = (block: Block & { text: string }, muted?: boolean) => (
    <div className="flex flex-col gap-3">
      {sentencesOf(block.text).map((en, i) => {
        const zh = translations[`${block.id}.${i}`]
        return (
          <div key={i} className="flex flex-col gap-1">
            <MarkedText
              block={block.id}
              page={block.page}
              lang="en"
              className={cn((zh || muted) && "text-muted-foreground")}
            >
              <Inline text={en} lookup={lookup} />
            </MarkedText>
            {zh && (
              <MarkedText
                block={block.id}
                page={block.page}
                lang="zh"
                className={cn(muted && "text-muted-foreground")}
              >
                <Inline text={zh} lookup={lookup} />
              </MarkedText>
            )}
          </div>
        )
      })}
    </div>
  )

  return (
    <article className="flex flex-col gap-6 leading-relaxed">
      {blocks.map((block) => {
        switch (block.kind) {
          case "heading": {
            const Tag = block.level <= 1 ? "h2" : "h3"
            return (
              <Tag
                key={block.id}
                id={block.id}
                className={cn(
                  "scroll-mt-24 font-heading font-medium",
                  block.level <= 1 ? "pt-6 text-title" : "pt-2"
                )}
              >
                <span
                  className={cn(
                    "block",
                    translations[block.id] && "text-muted-foreground"
                  )}
                >
                  <Inline text={block.text} />
                </span>
                {translations[block.id] && (
                  <span lang="zh-Hant" className="block">
                    <Inline text={translations[block.id]} />
                  </span>
                )}
              </Tag>
            )
          }
          case "paragraph":
            return (
              <section
                key={block.id}
                id={block.id}
                className="flex flex-col gap-6"
              >
                {sentences(block)}
                {/* Each figure it mentions, right below it. */}
                {block.mentions.map((key) => {
                  const figure = figures.get(key)
                  return figure ? (
                    <FigureView
                      key={key}
                      figure={figure}
                      src={src}
                      zh={translations[figure.id]}
                    />
                  ) : null
                })}
              </section>
            )
          case "figure":
            // Shown where paragraphs mention it; here only when none does.
            if (
              block.key &&
              mentioned.has(block.key) &&
              figures.get(block.key) === block
            )
              return null
            return (
              <FigureView
                key={block.id}
                figure={block}
                src={src}
                zh={translations[block.id]}
              />
            )
          case "equation":
            return <Tex key={block.id} tex={block.tex} display />
          case "note":
            return <div key={block.id}>{sentences(block, true)}</div>
          case "reference":
            return (
              <p
                key={block.id}
                id={block.id}
                className="flex gap-3 break-words"
              >
                <span className="text-muted-foreground">[{block.number}]</span>
                <span className="min-w-0">
                  <Inline text={block.text} />
                </span>
              </p>
            )
        }
      })}
    </article>
  )
}

function FigureView({
  figure,
  src,
  zh,
  compact,
}: {
  figure: Figure
  src: (name: string) => string
  /** The caption in Chinese. */
  zh?: string
  compact?: boolean
}) {
  return (
    <figure className="flex flex-col gap-3">
      {figure.images.length > 0 && (
        <div
          className={cn(
            "flex flex-wrap items-center justify-center gap-3 rounded-control border border-border p-3",
            compact && "p-2"
          )}
        >
          {figure.images.map((name) => (
            // Figures are files behind /files, sized by the column.
            // eslint-disable-next-line @next/next/no-img-element
            <img
              key={name}
              src={src(name)}
              alt=""
              loading="lazy"
              className={cn(
                "h-auto max-w-full",
                figure.images.length > 1 && "max-w-1/2"
              )}
            />
          ))}
        </div>
      )}
      {figure.table && <Table markdown={figure.table} />}
      {figure.code && (
        <pre className="overflow-x-auto rounded-control bg-muted p-3 font-mono">
          {figure.code}
        </pre>
      )}
      {figure.caption && (
        <figcaption
          className={cn("flex flex-col gap-1", compact && "line-clamp-4")}
        >
          <span lang="en" className="text-muted-foreground">
            <Inline text={figure.caption} />
          </span>
          {zh && (
            <span lang="zh-Hant">
              <Inline text={zh} />
            </span>
          )}
        </figcaption>
      )}
    </figure>
  )
}

/** A markdown table: the first row is the header, the rule is skipped. */
function Table({ markdown }: { markdown: string }) {
  const rows = markdown
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith("|") && !/^\|[\s:|-]+\|$/.test(line))
    .map((line) =>
      line
        .replace(/^\||\|$/g, "")
        .split(/(?<!\\)\|/)
        .map((cell) => cell.trim())
    )
  if (!rows.length) return null
  const [head, ...body] = rows
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse">
        <thead>
          <tr className="border-b border-border">
            {head.map((cell, i) => (
              <th key={i} className="px-3 py-2 text-left font-medium">
                <Inline text={cell} />
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {body.map((row, r) => (
            <tr key={r} className="border-b border-border last:border-0">
              {row.map((cell, i) => (
                <td key={i} className="px-3 py-2">
                  <Inline text={cell} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
